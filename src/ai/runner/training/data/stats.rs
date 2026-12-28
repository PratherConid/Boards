//! Coverage is measured on the same finalized probabilities the learner sees.
use super::super::runner::{
    game_record::Row,
    plan::SearchPlan,
    record::{Decision, Record},
};
use super::{Game, Partition};
use itertools::Itertools;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::BTreeMap;

#[derive(Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Prefix {
    rows: usize,
    legal: usize,
    positive: usize,
    entropy_sum: f64,
    weight: f64,
}

impl Prefix {
    fn add(&mut self, other: &Self) {
        self.rows += other.rows;
        self.legal += other.legal;
        self.positive += other.positive;
        self.entropy_sum += other.entropy_sum;
        self.weight += other.weight;
    }

    pub fn observe(&mut self, row: &Row, weight: f32) {
        self.rows += 1;
        self.legal += row.policy.len();
        self.weight += f64::from(weight);
        for &(_, probability) in &row.policy {
            if probability > 0. {
                self.positive += 1;
                let p = f64::from(probability);
                self.entropy_sum -= p * p.ln();
            }
        }
    }
}

pub fn event_counts(game: &Record) -> BTreeMap<String, usize> {
    let mut counts = BTreeMap::new();
    let mut add = |name: &str| *counts.entry(name.to_owned()).or_default() += 1;
    let mut cheap = false;
    for event in &game.events {
        match event.decision() {
            Some(Decision::Search {
                full,
                added,
                copies,
                policies,
                ..
            }) => {
                if *full {
                    add("full");
                    if matches!(game.plan, SearchPlan::SelfPlay(plan) if *added < plan.visits) {
                        add("reduced");
                    }
                    if policies.is_empty() {
                        add("fullWithoutRows");
                    }
                    if cheap {
                        add("fullAfterCheap");
                    }
                } else {
                    add("cheap");
                    if !policies.is_empty() {
                        add("cheapWithRows");
                    }
                }
                if *copies > 1 {
                    add("repeated");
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
    let mut events = BTreeMap::new();
    for g in games {
        for (event, n) in &g.events {
            *events.entry(event).or_insert(0usize) += n;
        }
        for (&depth, counts) in &g.retained.prefixes {
            by_prefix.entry(depth).or_default().add(counts);
        }
    }
    let encoders = games.iter().filter_map(|g| g.encoder.as_ref()).counts();
    let endings = games.iter().map(|g| &g.ending).counts();
    let splits = games.iter().counts_by(|g| match g.partition {
        Some(Partition::Train) => "train",
        Some(Partition::Valid) => "valid",
        _ => "empty",
    });
    let mut prefixes = json!({});
    for (depth, p) in by_prefix {
        let mut value = json!(p);
        value["targetCoverage"] = json!(p.positive as f64 / p.legal as f64);
        prefixes[depth.to_string()] = value;
    }
    let total = |f: fn(&Game) -> usize| games.iter().map(|g| f(g)).sum::<usize>();
    json!({
        "games":games.len(),"encoders":encoders,
        "boardSeeds":games.iter().filter_map(|g|g.board_seed).unique().count(),
        "prefixes":prefixes,"events":events,"endings":endings,"splits":splits,
        "decisions":total(|g|g.retained.decisions),"rows":total(|g|g.retained.rows),"bytes":total(|g|g.bytes),
        "visits":games.iter().map(|g|g.visits).sum::<u64>()
    })
}
