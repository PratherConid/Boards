use super::super::{files, store::Iteration, Result};
use super::{
    coverage::{self, Catalog, Family},
    splits::{History, Ledger},
    stats, Game, Partition, Records, FORMAT,
};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::BTreeSet;

#[derive(Serialize, Deserialize)]
pub struct Reference {
    pub raw: String,
    pub features: Option<String>,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Snapshot {
    pub format: String,
    pub data: String,
    pub games: Vec<Game>,
    pub split_history: History,
    pub fresh: Vec<Reference>,
    pub summary: Value,
    pub coverage: Value,
    pub shared_tree_starts: Vec<String>,
    pub fresh_training_rows: usize,
}

/// Retained games and split assignments survive across collections. A fit
/// only borrows the current window until the next collection is admitted.
pub struct ReplayBuffer<'a> {
    pub records: Records<'a>,
    ledger: Ledger,
    games: Vec<Game>,
}

pub struct Window<'w, 'a> {
    pub records: &'w mut Records<'a>,
    pub games: &'w [Game],
    pub history: &'w History,
    pub fresh_rows: usize,
    pub families: Vec<Family>,
}

fn overlap(games: &[&Game]) -> Vec<String> {
    let starts = |split| {
        games
            .iter()
            .filter(|g| g.tree && g.partition == Some(split))
            .map(|g| &g.start)
            .collect::<BTreeSet<_>>()
    };
    starts(Partition::Train)
        .intersection(&starts(Partition::Valid))
        .map(|s| (*s).clone())
        .collect()
}

impl<'a> ReplayBuffer<'a> {
    pub fn open(records: Records<'a>, history: History, games: Vec<Game>) -> Result<Self> {
        Ok(Self {
            ledger: Ledger::read(records.data, history)?,
            records,
            games,
        })
    }

    pub fn freeze(
        &mut self,
        work: &Iteration,
        seed: u64,
        catalog: &Catalog,
        mut fresh: Vec<Game>,
        offline: bool,
    ) -> Result<Window<'_, 'a>> {
        let mut games = std::mem::take(&mut self.games);
        let ledger = &mut self.ledger;
        let train = self.records.training;
        ledger.assign(self.records.data, &mut fresh, seed, train.validation)?;
        let old = games.len();
        games.append(&mut fresh);
        let recent = &games[old..];
        // Keep the tail of each partition independently. An offline dataset
        // already describes a frozen union and retains its original task order.
        let tail = |split, limit| {
            games
                .iter()
                .enumerate()
                .rev()
                .filter(move |(_, g)| g.partition == Some(split))
                .map(|(i, _)| i)
                .take(limit)
                .collect::<Vec<_>>()
                .into_iter()
                .rev()
        };
        let valid =
            ((train.window_games as f64 * train.validation).round_ties_even() as usize).max(1);
        let indices: Vec<usize> = if offline {
            (0..games.len()).collect()
        } else {
            tail(Partition::Train, train.window_games)
                .chain(tail(Partition::Valid, valid))
                .collect()
        };
        let retained = indices.iter().map(|&i| &games[i]).collect::<Vec<_>>();
        let (coverage, families) = coverage::index(catalog, recent, &retained, train, offline)?;
        let shared_tree_starts = overlap(&retained);
        if !shared_tree_starts.is_empty() {
            eprintln!(
                "Warning: {} saved starting paths occur in both splits.",
                shared_tree_starts.len()
            );
        }
        if !ledger.history.known_ancestry {
            eprintln!(
                "Warning: prior exposure of warm-start weights to validation games is unknown."
            );
        }
        let fresh_training_rows = indices
            .iter()
            .filter(|&&i| i >= old && games[i].partition == Some(Partition::Train))
            .map(|&i| games[i].rows)
            .sum();
        let summary = stats::summarize(&recent.iter().collect::<Vec<_>>());
        let fresh = recent
            .iter()
            .map(|g| Reference {
                raw: g.loc.raw.clone(),
                features: g.loc.features.clone(),
            })
            .collect();
        let mut all = games.into_iter().map(Some).collect::<Vec<_>>();
        let snapshot = Snapshot {
            format: FORMAT.into(),
            data: "../data".into(),
            games: indices
                .into_iter()
                .map(|i| all[i].take().unwrap())
                .collect(),
            split_history: ledger.history.clone(),
            fresh,
            summary,
            coverage,
            shared_tree_starts,
            fresh_training_rows,
        };
        files::save(&work.folder.join("dataset.json"), &snapshot)?;
        self.games = snapshot.games;
        Ok(Window {
            records: &mut self.records,
            games: &self.games,
            history: &ledger.history,
            fresh_rows: fresh_training_rows,
            families,
        })
    }
}
