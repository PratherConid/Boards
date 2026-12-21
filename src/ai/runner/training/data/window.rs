use super::super::{files, store::Iteration, Result};
use super::{
    coverage::{self, Catalog, Family},
    splits, stats, Game, Partition, Records, FORMAT,
};
use crate::game::Sampler;
use serde::{Deserialize, Serialize};
use serde_json::Value;

#[derive(Serialize, Deserialize)]
pub struct Reference {
    pub id: usize,
    pub features: bool,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Snapshot {
    pub format: String,
    pub data: String,
    pub games: Vec<Game>,
    pub fresh: Vec<Reference>,
    pub summary: Value,
    pub coverage: Value,
    pub fresh_training_rows: usize,
}

/// Retained games and split assignments survive across collections. A fit
/// only borrows the current window until the next collection is admitted.
pub struct ReplayBuffer<'a> {
    pub records: Records<'a>,
    games: Vec<Game>,
}

pub struct Window<'w, 'a> {
    pub records: &'w mut Records<'a>,
    pub games: &'w [Game],
    pub fresh_rows: usize,
    pub families: Vec<Family>,
}

impl<'a> ReplayBuffer<'a> {
    pub fn open(records: Records<'a>, games: Vec<Game>) -> Self {
        Self { records, games }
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
        let train = self.records.training;
        splits::assign(
            &mut fresh,
            games.iter().any(|g| g.partition == Some(Partition::Train)),
            Sampler(seed.wrapping_add(work.number as u64)),
            train.validation,
        )?;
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
        let fresh_training_rows = indices
            .iter()
            .filter(|&&i| i >= old && games[i].partition == Some(Partition::Train))
            .map(|&i| games[i].rows)
            .sum();
        let summary = stats::summarize(&recent.iter().collect::<Vec<_>>());
        let fresh = recent
            .iter()
            .map(|g| Reference {
                id: g.loc.id,
                features: g.feature_bytes > 0,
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
            fresh,
            summary,
            coverage,
            fresh_training_rows,
        };
        files::save(&work.folder.join("dataset.json"), &snapshot)?;
        self.games = snapshot.games;
        Ok(Window {
            records: &mut self.records,
            games: &self.games,
            fresh_rows: fresh_training_rows,
            families,
        })
    }
}
