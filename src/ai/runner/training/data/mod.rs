//! A dataset contains a bounded index of verified games. Sampling and
//! validation share the same store of finalized training records.
pub mod coverage;
mod features;
pub use features::Records;
pub mod splits;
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
    settings::SplitBy,
    Result,
};
use crate::Id;
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;

pub const FORMAT: &str = "boards-dataset-v7";
pub type TaskKey = (String, String, usize);

#[derive(Clone, Serialize, Deserialize)]
pub struct Locator {
    pub raw: String,
    pub features: Option<String>,
    pub family: String,
    pub recipe: String,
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
    pub group: String,
    pub rows: usize,
    pub decisions: usize,
    pub size: usize,
    pub bytes: usize,
    pub feature_bytes: usize,
    pub source: usize,
    pub tree: bool,
    pub lineage: String,
    pub setup: String,
    pub start: String,
    pub trajectory: String,
    pub topology: String,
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
        r: Record,
        raw: &[u8],
        partition: Option<Partition>,
        teacher: Option<&Selection>,
    ) -> Result<Game> {
        if r.utility != *self.utility {
            return Err(format!("Task {} uses different game utility settings.", r.index).into());
        }
        let mut prefixes = BTreeMap::<usize, stats::Prefix>::new();
        let replay::Decoded {
            game,
            topology_group,
            start,
            trajectory,
            ..
        } = replay::decode(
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
        let (features, feature_bytes) = self.store(game)?;
        let lineage = r.lineage();
        let group = match self.training.split_by {
            SplitBy::Game => lineage.clone(),
            SplitBy::Topology => topology_group.clone(),
        };
        let events = stats::event_counts(&r);
        let loc = Locator {
            raw: Blob::Game.put(self.data, raw)?,
            features,
            family: r.origin.family,
            recipe: r.origin.recipe,
        };
        Ok(Game {
            key: (r.run, r.split, r.index),
            loc,
            partition,
            group,
            decisions,
            rows: r.examples.len(),
            size,
            bytes: raw.len(),
            feature_bytes,
            source: r.origin.source,
            tree: r.origin.head.is_some(),
            lineage,
            setup: r.setup_digest,
            start,
            trajectory,
            topology: topology_group,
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
