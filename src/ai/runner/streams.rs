//! Independent, reproducible streams. None depends on the worker or on
//! the number of random draws made by another part of the search.
use super::Options;
use crate::game::Sampler;
use sha2::{Digest, Sha256};

pub const VERSION: &str = "sha256-splitmix64-v1";

pub struct Streams {
    task: Sha256,
    pair: Sha256,
    pub sample: usize,
}

impl Streams {
    pub fn new(o: &Options, index: usize) -> Self {
        Self::seeded(o.seed, &o.split, index, o.plan)
    }

    pub fn seeded(seed: u64, split: &str, index: usize, plan: super::plan::SearchPlan) -> Self {
        let mut root = Sha256::new();
        root.update(VERSION);
        root.update(seed.to_le_bytes());
        root.update((split.len() as u64).to_le_bytes());
        root.update(split.as_bytes());
        let key = |n: usize| root.clone().chain_update((n as u64).to_le_bytes());
        let sample = if plan.paired() { index / 2 } else { index };
        Self {
            task: key(index),
            pair: key(sample),
            sample,
        }
    }

    fn stream(key: &Sha256, label: &str, draw: usize) -> Sampler {
        let bytes = key
            .clone()
            .chain_update((label.len() as u64).to_le_bytes())
            .chain_update(label.as_bytes())
            .chain_update((draw as u64).to_le_bytes())
            .finalize();
        Sampler(u64::from_le_bytes(bytes[..8].try_into().unwrap()))
    }

    pub fn game(&self, label: &str, decision: usize) -> Sampler {
        Self::stream(&self.task, label, decision)
    }

    pub fn shared(&self, label: &str) -> Sampler {
        self.shared_index(label, 0)
    }

    pub fn shared_index(&self, label: &str, index: usize) -> Sampler {
        Self::stream(&self.pair, label, index)
    }

    pub fn setup_seeds(&self) -> [u32; 2] {
        ["board", "setup"].map(|label| self.shared(label).index_u64(1 << 32) as u32)
    }
}
