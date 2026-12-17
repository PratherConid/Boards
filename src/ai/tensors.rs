//! The graph input contract. Edges never connect different boards in a batch.
use super::model::Layout;
use crate::{graph::Graph, Result};
use serde::{Deserialize, Serialize};
use std::{
    hash::{Hash, Hasher},
    sync::Arc,
};

#[derive(PartialEq, Eq, Hash, Serialize, Debug)]
pub struct Topology {
    pub sources: Vec<i64>,
    pub targets: Vec<i64>,
    pub degree: Vec<usize>,
}

impl Topology {
    pub fn new(board: &Graph) -> Arc<Self> {
        let mut sources = Vec::new();
        let mut targets = Vec::new();
        let mut degree = Vec::new();
        for (i, neighbors) in board.neighbors.iter().enumerate() {
            degree.push(neighbors.len());
            for j in neighbors {
                sources.push(j.index() as i64);
                targets.push(i as i64);
            }
        }
        Arc::new(Self {
            sources,
            targets,
            degree,
        })
    }
}

#[derive(Debug, Serialize, Default)]
pub struct Features {
    pub nodes: Vec<f32>,
    pub context: Vec<f32>,
}

#[derive(Debug)]
pub struct Input {
    pub topology: Arc<Topology>,
    pub features: Features,
}

impl Input {
    pub fn new(topology: &Arc<Topology>, features: Features, layout: &Layout) -> Result<Self> {
        if features.nodes.len() != topology.degree.len() * layout.vertex.len()
            || features.context.len() != layout.global.len()
            || !features
                .nodes
                .iter()
                .chain(&features.context)
                .all(|x| x.is_finite())
        {
            return Err("Features disagree with the registered encoder.".into());
        }
        Ok(Self {
            topology: Arc::clone(topology),
            features,
        })
    }

    #[cfg(all(feature = "training", not(target_arch = "wasm32")))]
    pub fn packed_bytes(&self) -> usize {
        4 * (self.features.nodes.len() + self.features.context.len() + 1)
            + 12 * self.vertices()
            + 16 * self.topology.sources.len()
    }

    pub fn vertices(&self) -> usize {
        self.topology.degree.len()
    }

    fn bits(&self) -> impl Iterator<Item = u32> + '_ {
        self.features
            .nodes
            .iter()
            .chain(&self.features.context)
            .map(|x| x.to_bits())
    }
}

// This is exact input equality within one model. It is never a game-state key.
impl PartialEq for Input {
    fn eq(&self, other: &Self) -> bool {
        self.topology == other.topology && self.bits().eq(other.bits())
    }
}
impl Eq for Input {}
impl Hash for Input {
    fn hash<H: Hasher>(&self, state: &mut H) {
        self.topology.hash(state);
        for x in self.bits() {
            x.hash(state);
        }
    }
}

#[derive(Default, Serialize)]
pub struct Batch {
    pub nodes: Vec<f32>,
    pub context: Vec<f32>,
    pub sources: Vec<i64>,
    pub targets: Vec<i64>,
    pub degree: Vec<f32>,
    pub graph: Vec<i64>,
    pub sizes: Vec<f32>,
}

impl Batch {
    pub fn pack<'a>(inputs: impl IntoIterator<Item = &'a Input>) -> Self {
        let mut batch = Self::default();
        for input in inputs {
            let offset = batch.degree.len() as i64;
            let topology = &input.topology;
            batch.nodes.extend_from_slice(&input.features.nodes);
            batch.context.extend_from_slice(&input.features.context);
            batch
                .sources
                .extend(topology.sources.iter().map(|i| i + offset));
            batch
                .targets
                .extend(topology.targets.iter().map(|i| i + offset));
            batch
                .degree
                .extend(topology.degree.iter().map(|&d| d as f32));
            batch.graph.extend(std::iter::repeat_n(
                batch.sizes.len() as i64,
                input.vertices(),
            ));
            batch.sizes.push(input.vertices() as f32);
        }
        batch
    }
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Prediction {
    pub sites: Vec<f32>,
    pub extras: Vec<f32>,
    pub values: Vec<f32>,
}

impl Prediction {
    pub fn validate(&self, layout: &Layout, vertices: usize) -> Result<()> {
        if self.sites.len() != vertices
            || self.extras.len() != layout.extras.len()
            || self.values.len() != layout.values.len()
            || !self.sites.iter().chain(&self.extras).all(|x| x.is_finite())
            || !self.values.iter().all(|v| (-1.0..=1.0).contains(v))
        {
            return Err("Invalid neural policy or values.".into());
        }
        Ok(())
    }

    pub fn masked(&self, actions: &[usize]) -> Result<Vec<f32>> {
        actions
            .iter()
            .map(|&i| {
                if i < self.sites.len() {
                    Ok(self.sites[i])
                } else {
                    self.extras
                        .get(i - self.sites.len())
                        .copied()
                        .ok_or_else(|| "Missing action in the neural policy.".into())
                }
            })
            .collect()
    }
}
