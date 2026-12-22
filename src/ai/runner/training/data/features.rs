//! A game stays in memory for as long as the replay window needs it.
//! Only collection and window maintenance can read or write trajectories.
use super::{
    super::{
        files,
        runner::{game_record::GameRecord, record::Record, replay},
        settings::{Settings, Training},
        Result,
    },
    Game,
};
use crate::ai::ModelSpec;
use std::{
    collections::{btree_map::Entry, BTreeMap, BTreeSet},
    path::Path,
};

pub struct Records<'a> {
    pub(super) data: &'a Path,
    pub model: &'a ModelSpec,
    pub(super) training: &'a Training,
    pub(super) utility: &'a crate::ai::utility::Options,
    pub(super) games: BTreeMap<usize, GameRecord>,
}

impl<'a> Records<'a> {
    pub fn new(data: &'a Path, model: &'a ModelSpec, cfg: &'a Settings) -> Self {
        Self {
            data,
            model,
            training: &cfg.training,
            utility: &cfg.utility,
            games: BTreeMap::new(),
        }
    }

    pub fn raw(&self, id: usize) -> Result<Vec<u8>> {
        files::read_game(self.data, id)
    }

    /// A deferred decision may outlive its window. Keep its game available
    /// without making any of its other decisions eligible for sampling.
    fn needed(window: &[Game], pending: Option<usize>) -> BTreeSet<usize> {
        window
            .iter()
            .filter(|g| g.retained.rows != 0)
            .map(|g| g.loc.id)
            .chain(pending)
            .collect()
    }

    pub fn restore(&mut self, window: &[Game], pending: Option<usize>) -> Result<()> {
        for id in Self::needed(window, pending) {
            self.load(id)?;
        }
        Ok(())
    }

    pub(super) fn trim(&mut self, window: &[Game], pending: Option<usize>) {
        let needed = Self::needed(window, pending);
        self.games.retain(|id, _| needed.contains(id));
    }

    /// Read trajectories only to rebuild games on resume or window growth.
    pub(super) fn load(&mut self, id: usize) -> Result<(Record, usize)> {
        let raw = self.raw(id)?;
        let record: Record = serde_json::from_slice(&raw)?;
        if let Entry::Vacant(slot) = self.games.entry(id) {
            slot.insert(replay::decode(&record, self.model, None)?.game);
        }
        Ok((record, raw.len()))
    }
}
