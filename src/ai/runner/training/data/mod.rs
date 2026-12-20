//! A dataset contains a bounded index of verified games. Sampling and
//! validation read tensors lazily from the immutable, rebuildable cache.
pub mod coverage;
pub mod features;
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
    settings::{SplitBy, Training},
    Result,
};
use crate::{ai::Contract, Id};
use serde::{Deserialize, Serialize};
use std::{collections::BTreeMap, path::Path};

pub const FORMAT: &str = "boards-dataset-v5";
pub type TaskKey = (String, String, usize);

#[derive(Clone, Serialize, Deserialize)]
pub struct Locator {
    pub raw: String,
    pub features: Option<String>,
    pub family: String,
    pub recipe: String,
    pub keys: Vec<String>,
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
    pub ending: String,
}

pub struct Import<'a> {
    pub data: &'a Path,
    pub contract: &'a Contract,
    pub training: &'a Training,
    pub teacher: Option<&'a Selection>,
}

impl Import<'_> {
    pub fn verify(&self, r: Record, raw: &[u8], partition: Option<Partition>) -> Result<Game> {
        let replay = replay::decode(&r, self.contract, self.teacher)?;
        let (features, feature_bytes) = if r.examples.is_empty() {
            (None, 0)
        } else {
            let bytes = features::build(&r, &replay, self.training.policy_target)?;
            (Some(Blob::Features.put(self.data, &bytes)?), bytes.len())
        };
        let lineage = r.lineage();
        let group = match self.training.split_by {
            SplitBy::Game => lineage.clone(),
            SplitBy::Topology => replay.topology_group.clone(),
        };
        let decisions = replay.decisions.len();
        let prefixes = stats::prefix_counts(&replay.decisions);
        let events = stats::event_counts(&r);
        let replay::Decoded {
            topology,
            topology_group,
            contract,
            start,
            trajectory,
            ..
        } = replay;
        let loc = Locator {
            raw: Blob::Game.put(self.data, raw)?,
            features,
            family: r.origin.family,
            recipe: r.origin.recipe,
            keys: contract.keys(),
        };
        Ok(Game {
            key: (r.run, r.split, r.index),
            loc,
            partition,
            group,
            decisions,
            rows: r.examples.len(),
            size: topology.vertices(),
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
            ending: r.result["kind"]
                .as_str()
                .ok_or("Missing ending kind.")?
                .to_owned(),
        })
    }
}
