use super::super::{
    runner::game_record::GameRecord,
    store::{Iteration, State, Store},
    Result, Run,
};
use super::{
    coverage::{self, Coverage},
    history::{History, Index, Rows},
    schedule::Totals,
    splits, stats, Game, Partition, Records,
};
use crate::game::Sampler;
use serde::Serialize;
use serde_json::Value;
use std::collections::BTreeMap;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Dataset {
    #[serde(flatten)]
    index: Index,
    summary: Value,
    pub coverage: Coverage,
    fresh_training_rows: usize,
    window_rows: usize,
}

/// Retained games and split assignments survive across collections. A fit
/// only borrows the current window until the next collection is admitted.
pub struct ReplayBuffer<'a> {
    pub records: Records<'a>,
    store: &'a Store,
    games: Vec<Game>,
    totals: Totals,
}

#[derive(Clone, Copy, PartialEq)]
pub enum Mode {
    Collecting,
    SelfPlay,
    Offline,
}

pub struct Window<'w> {
    records: &'w BTreeMap<usize, GameRecord>,
    pub games: &'w [Game],
    pub fresh_rows: usize,
    pub total_rows: usize,
    pub dataset: Dataset,
    pub mode: Mode,
}

impl Window<'_> {
    pub fn record(&self, id: usize) -> Result<&GameRecord> {
        self.records
            .get(&id)
            .ok_or_else(|| format!("Game {id} is outside the replay window.").into())
    }
}

pub fn training_rows(games: &[Game]) -> usize {
    games
        .iter()
        .filter(|g| g.partition == Some(Partition::Train))
        .map(|g| g.retained.rows)
        .sum()
}

impl<'a> ReplayBuffer<'a> {
    pub fn open(
        mut records: Records<'a>,
        store: &'a Store,
        state: &State,
        pending: Option<usize>,
    ) -> Result<Self> {
        let mut games = vec![];
        let mut totals = Totals::default();
        if state.progress.iteration > 0 {
            let history = History::read(store, state, state.progress.iteration)?;
            totals = history.latest().totals;
            let retained = history.latest().retained;
            games = records.restore(history, usize::MAX, retained, pending)?;
        }
        Ok(Self {
            records,
            store,
            games,
            totals,
        })
    }

    pub fn restored(&self) -> (usize, usize) {
        (self.totals.training, training_rows(&self.games))
    }

    pub fn freeze(
        &mut self,
        work: &Iteration,
        run: &Run,
        mut fresh: Vec<Game>,
        pending: Option<usize>,
    ) -> Result<Window<'_>> {
        let offline = run.offline();
        let train = self.records.training;
        splits::assign(
            &mut fresh,
            self.totals.training > 0,
            Sampler(run.settings.seed.wrapping_add(work.number as u64)),
            train.validation,
        )?;
        let fresh_training_rows = self.totals.add(&fresh);
        let window_rows = if offline {
            self.totals.training
        } else {
            self.totals.window_rows(train)?
        };
        let mut games = std::mem::take(&mut self.games);
        let start = games.len();
        games.append(&mut fresh);
        let end = games.len();
        let indices = if offline {
            // A frozen import already describes the requested union.
            (start..end).collect()
        } else {
            // While waiting for minRows, keep the rows that will seed the first fit.
            let limit = window_rows.max(train.min_rows);
            let valid = ((limit as f64 * train.validation).round_ties_even() as usize).max(1);
            let mut tail = |split, limit| {
                self.records
                    .retain_tail(self.store, work.number, &mut games, split, limit)
            };
            let mut indices = tail(Partition::Train, limit.min(self.totals.training))?;
            indices.extend(tail(Partition::Valid, valid.min(self.totals.validation))?);
            indices
        };
        let recent = &games[start..end];
        let retained = indices.iter().map(|&i| &games[i]).collect::<Vec<_>>();
        let producer = (!offline).then_some((run.id.as_str(), run.settings.sources.len()));
        let coverage = coverage::report(producer, recent, &retained)?;
        let summary = stats::summarize(&recent.iter().collect::<Vec<_>>());
        let counts = Rows::count(&retained);
        let dataset = Dataset {
            index: Index::new(recent, self.totals, counts),
            summary,
            coverage,
            fresh_training_rows,
            window_rows,
        };
        let mut slots = games.into_iter().map(Some).collect::<Vec<_>>();
        self.games = indices
            .into_iter()
            .map(|i| slots[i].take().unwrap())
            .collect();
        self.records.trim(&self.games, pending);
        Ok(Window {
            records: &self.records.games,
            games: &self.games,
            fresh_rows: fresh_training_rows,
            total_rows: self.totals.training,
            dataset,
            mode: if offline {
                Mode::Offline
            } else if window_rows == 0 {
                Mode::Collecting
            } else {
                Mode::SelfPlay
            },
        })
    }
}
