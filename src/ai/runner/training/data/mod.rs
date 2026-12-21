//! A dataset contains a bounded index of verified games. Sampling and
//! validation share the same store of finalized training records.
pub mod coverage;
mod features;
pub use features::Records;
mod splits;
mod stats;
pub mod window;

use super::{
    files::Blob,
    runner::{
        lineup::Selection,
        plan::SearchPlan,
        record::{Record, Teacher},
        replay,
    },
    Result,
};
use crate::Id;
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;

pub const FORMAT: &str = "boards-dataset-v8";
pub type TaskKey = (String, String, usize);

#[derive(Clone, Serialize, Deserialize)]
pub struct Locator {
    pub id: usize,
    pub family: String,
}

#[derive(Clone, Copy, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Partition {
    Train,
    Valid,
    Empty,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Game {
    pub key: TaskKey,
    #[serde(flatten)]
    pub loc: Locator,
    pub partition: Option<Partition>,
    pub rows: usize,
    pub decisions: usize,
    pub size: usize,
    pub bytes: usize,
    pub feature_bytes: usize,
    pub source: usize,
    pub seed: Id,
    pub board_seed: Option<u64>,
    pub encoder: Option<String>,
    pub plan: SearchPlan,
    pub teachers: Vec<Teacher>,
    pub visits: u64,
    pub prefixes: BTreeMap<usize, stats::Prefix>,
    pub events: BTreeMap<String, usize>,
    pub ending: crate::game::Termination,
}

impl Records<'_> {
    pub fn verify(
        &mut self,
        id: usize,
        r: Record,
        raw: &[u8],
        partition: Option<Partition>,
        teacher: Option<&Selection>,
    ) -> Result<Game> {
        if r.utility != *self.utility {
            return Err(format!("Task {} uses different game utility settings.", r.index).into());
        }
        let mut prefixes = BTreeMap::<usize, stats::Prefix>::new();
        let replay::Decoded { game, .. } = replay::decode(
            &r,
            self.model,
            teacher,
            self.training.policy_target,
            |row, weights| {
                prefixes
                    .entry(row.draft.len())
                    .or_default()
                    .observe(row, &weights);
            },
        )?;
        let decisions = game.decisions.len();
        let size = game.topology.vertices();
        Blob::Game.put(self.data, id, raw)?;
        let feature_bytes = self.store(id, game)?;
        let events = stats::event_counts(&r);
        let loc = Locator {
            id,
            family: r.origin.family,
        };
        Ok(Game {
            key: (r.run, r.split, r.index),
            loc,
            partition,
            decisions,
            rows: r.examples.len(),
            size,
            bytes: raw.len(),
            feature_bytes,
            source: r.origin.source,
            seed: r.seed,
            board_seed: r
                .origin
                .generator
                .as_ref()
                .and_then(|g| g["program"]["seed"].as_u64()),
            encoder: r.encoder,
            plan: r.plan,
            teachers: r.teachers,
            visits: r.visits.iter().sum(),
            prefixes,
            events,
            ending: r.result.ok_or("Missing ending kind.")?.kind,
        })
    }
}
