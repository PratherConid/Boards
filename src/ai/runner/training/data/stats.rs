//! Coverage counts retain the difference between raw, pruned and LCB targets.
use super::super::runner::record::{Decision, Record};
use super::{Game, Partition};
use crate::ai::runner::targets::DecisionRows;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::{BTreeMap, HashSet};

#[derive(Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Prefix {
    rows: usize,
    visits: u64,
    legal: usize,
    visited: usize,
    retained: usize,
    raw_entropy_sum: f64,
    pruned_visits: u64,
    lcb_added_weight: f64,
    weight: f64,
}

impl Prefix {
    fn add(&mut self, other: &Self) {
        self.rows += other.rows;
        self.visits += other.visits;
        self.legal += other.legal;
        self.visited += other.visited;
        self.retained += other.retained;
        self.raw_entropy_sum += other.raw_entropy_sum;
        self.pruned_visits += other.pruned_visits;
        self.lcb_added_weight += other.lcb_added_weight;
        self.weight += other.weight;
    }
}

pub fn prefix_counts(decisions: &[DecisionRows]) -> BTreeMap<usize, Prefix> {
    let mut counts = BTreeMap::new();
    for prefix in decisions.iter().flat_map(|decision| &decision.prefixes) {
        let row = prefix.policy.example;
        let weights = &prefix.policy.weights;
        let stats = counts
            .entry(row.draft.len())
            .or_insert_with(Prefix::default);
        let total = row.policy.iter().map(|(_, n)| u64::from(*n)).sum::<u64>();
        stats.rows += 1;
        stats.visits += total;
        stats.legal += row.policy.len();
        stats.weight += f64::from(row.weight);
        for (&(_, n), &(kept, w)) in row.policy.iter().zip(weights) {
            if n > 0 {
                stats.visited += 1;
                let p = f64::from(n) / total as f64;
                stats.raw_entropy_sum -= p * p.ln();
            }
            stats.retained += usize::from(kept > 0);
            stats.pruned_visits += u64::from(n - kept);
            stats.lcb_added_weight += w - f64::from(kept);
        }
    }
    counts
}

pub fn event_counts(game: &Record) -> BTreeMap<String, usize> {
    let mut counts = BTreeMap::new();
    let mut add = |name: &str| *counts.entry(name.to_owned()).or_default() += 1;
    let labelled: HashSet<_> = game.examples.iter().map(|r| r.node.index()).collect();
    let mut cheap = false;
    for (i, event) in game.events.iter().enumerate() {
        match event.trace.as_ref().map(|t| &t.decision) {
            Some(Decision::Search { full, .. }) => {
                if *full {
                    add("full");
                    if !labelled.contains(&i) {
                        add("fullWithoutRows");
                    }
                    if cheap {
                        add("fullAfterCheap");
                    }
                } else {
                    add("cheap");
                }
                cheap = !*full;
            }
            Some(mode) => add(json!(mode)["mode"].as_str().unwrap()),
            None => add(json!(event.rule)["kind"].as_str().unwrap()),
        }
    }
    counts
}

pub fn summarize(games: &[&Game]) -> Value {
    let mut by_prefix = BTreeMap::<usize, Prefix>::new();
    let (mut events, mut encoders, mut endings, mut splits) = (
        BTreeMap::new(),
        BTreeMap::new(),
        BTreeMap::new(),
        BTreeMap::new(),
    );
    for g in games {
        for (event, n) in &g.events {
            *events.entry(event).or_insert(0usize) += n;
        }
        for (&depth, counts) in &g.prefixes {
            by_prefix.entry(depth).or_default().add(counts);
        }
        if let Some(encoder) = &g.encoder {
            *encoders.entry(encoder).or_insert(0usize) += 1;
        }
        *endings.entry(&g.ending).or_insert(0usize) += 1;
        let key = match g.partition {
            Some(Partition::Train) => "train",
            Some(Partition::Valid) => "valid",
            _ => "empty",
        };
        *splits.entry(key).or_insert(0usize) += 1;
    }
    let mut prefixes = json!({});
    for (depth, p) in by_prefix {
        let mut value = json!(p);
        value["visitCoverage"] = json!(p.visited as f64 / p.legal as f64);
        value["targetCoverage"] = json!(p.retained as f64 / p.legal as f64);
        value["prunedFraction"] = json!(p.pruned_visits as f64 / p.visits as f64);
        prefixes[depth.to_string()] = value;
    }
    let distinct =
        |f: fn(&Game) -> &String| games.iter().map(|g| f(g)).collect::<HashSet<_>>().len();
    let total = |f: fn(&Game) -> usize| games.iter().map(|g| f(g)).sum::<usize>();
    json!({
        "games":games.len(),"setupDigests":distinct(|g|&g.setup),
        "boardSeeds":games.iter().filter_map(|g|g.board_seed).collect::<HashSet<_>>().len(),
        "groups":distinct(|g|&g.group),"encoders":encoders,"starts":distinct(|g|&g.start),
        "trajectories":distinct(|g|&g.trajectory),"topologies":distinct(|g|&g.topology),
        "prefixes":prefixes,"events":events,"endings":endings,"splits":splits,
        "decisions":total(|g|g.decisions),"rows":total(|g|g.rows),"bytes":total(|g|g.bytes),
        "featureBytes":total(|g|g.feature_bytes),"visits":games.iter().map(|g|g.visits).sum::<u64>()
    })
}
