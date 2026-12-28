//! Encoded games live in memory only. Resume and window growth decode
//! selected records from the same iteration files used by offline replay.
use super::{
    super::{
        runner::game_record::GameRecord,
        settings::{Settings, Training},
        Result,
    },
    history::{History, Rows},
    Game,
};
use crate::ai::{targets::AuxiliaryHeads, ModelSpec};
use std::collections::{BTreeMap, BTreeSet};

pub struct Records<'a> {
    pub model: &'a ModelSpec,
    pub heads: AuxiliaryHeads,
    pub(super) training: &'a Training,
    pub(super) games: BTreeMap<usize, GameRecord>,
}

impl<'a> Records<'a> {
    pub fn new(model: &'a ModelSpec, cfg: &'a Settings) -> Self {
        Self {
            model,
            heads: cfg.training.heads(&model.contract),
            training: &cfg.training,
            games: BTreeMap::new(),
        }
    }

    pub(super) fn restore(
        &mut self,
        history: History<'_>,
        before: usize,
        rows: Rows,
        pending: Option<usize>,
    ) -> Result<Vec<Game>> {
        let mut games = Vec::new();
        history.visit(before, rows, pending, |id, raw, partition, limit| {
            let record = serde_json::from_slice(raw)?;
            let mut item = self.verify(id, record, raw, None, Some(limit))?;
            if item.retained.rows < limit {
                return Err(format!("Too few saved rows for game {id}.").into());
            }
            if limit != 0 {
                item.partition = Some(partition);
                games.push(item);
            }
            Ok(())
        })?;
        Ok(games)
    }

    /// A deferred decision may outlive its window. Keep its game available
    /// without making its other decisions eligible for sampling.
    pub(super) fn trim(&mut self, window: &[Game], pending: Option<usize>) {
        let needed: BTreeSet<_> = window
            .iter()
            .filter(|g| g.retained.rows != 0)
            .map(|g| g.id)
            .chain(pending)
            .collect();
        self.games.retain(|id, _| needed.contains(id));
    }
}
