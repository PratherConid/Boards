//! Observations stay in vertex order. Only a model's static inputs and
//! their batch offsets depend on how it processes the topology.
use super::{
    grid::{GridInput, GridSpec},
    model::Layout,
};
use crate::{graph::Graph, Result};
use serde::{Deserialize, Serialize};
use std::{
    hash::{DefaultHasher, Hash, Hasher},
    sync::Arc,
};

#[derive(PartialEq, Eq, Hash, Serialize, Deserialize, Debug)]
#[serde(untagged)]
pub(super) enum StaticInputs {
    Graph {
        sources: Vec<i64>,
        targets: Vec<i64>,
        degree: Vec<usize>,
    },
    Grid(GridInput),
}

/// Immutable within a board/model binding. Cache the hash once, while keeping
/// full array equality for matches between independently prepared boards.
#[derive(PartialEq, Eq, Serialize, Debug)]
#[serde(transparent)]
pub struct Topology {
    #[serde(skip)]
    fingerprint: u64,
    inputs: StaticInputs,
}

impl Hash for Topology {
    fn hash<H: Hasher>(&self, state: &mut H) {
        self.fingerprint.hash(state);
    }
}

impl Topology {
    pub fn new(board: &Graph, grid: Option<&GridSpec>) -> Result<Arc<Self>> {
        if let Some(grid) = grid {
            return Ok(Self::prepare(StaticInputs::Grid(grid.prepare(board)?)));
        }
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
        Ok(Self::prepare(StaticInputs::Graph {
            sources,
            targets,
            degree,
        }))
    }

    pub(super) fn prepare(inputs: StaticInputs) -> Arc<Self> {
        let mut state = DefaultHasher::new();
        inputs.hash(&mut state);
        Arc::new(Self {
            fingerprint: state.finish(),
            inputs,
        })
    }

    pub(super) fn inputs(&self) -> &StaticInputs {
        &self.inputs
    }

    pub fn vertices(&self) -> usize {
        match &self.inputs {
            StaticInputs::Graph { degree, .. } => degree.len(),
            StaticInputs::Grid(grid) => grid.slots.len(),
        }
    }

    pub fn bytes(&self) -> usize {
        match &self.inputs {
            StaticInputs::Graph {
                sources, degree, ..
            } => 16 * sources.len() + 8 * degree.len(),
            StaticInputs::Grid(grid) => 8 * grid.slots.len() + 4 * grid.geometry.len(),
        }
    }
}

#[derive(Debug, Serialize, Deserialize, Default)]
pub struct Features {
    pub nodes: Vec<f32>,
    pub context: Vec<f32>,
}

#[derive(Debug)]
pub struct Input {
    pub topology: Arc<Topology>,
    pub features: Features,
}

impl Features {
    pub fn validate(&self, vertices: usize, layout: &Layout) -> Result<()> {
        if self.nodes.len() != vertices * layout.vertex.len()
            || self.context.len() != layout.global.len()
            || !self
                .nodes
                .iter()
                .chain(&self.context)
                .all(|x| x.is_finite())
        {
            return Err("Features disagree with the registered encoder.".into());
        }
        Ok(())
    }
}

impl Input {
    #[cfg(all(feature = "training", not(target_arch = "wasm32")))]
    pub fn packed_bytes(&self) -> usize {
        let dynamic = 4 * (self.features.nodes.len() + self.features.context.len());
        dynamic
            + match self.topology.inputs() {
                StaticInputs::Graph { sources, .. } => {
                    12 * self.vertices() + 16 * sources.len() + 4
                }
                StaticInputs::Grid(_) => self.topology.bytes(),
            }
    }

    pub fn vertices(&self) -> usize {
        self.topology.vertices()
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

#[derive(Serialize)]
pub struct Batch {
    pub nodes: Vec<f32>,
    pub context: Vec<f32>,
    #[serde(flatten)]
    pub structure: Structure,
}

#[derive(Serialize)]
#[serde(untagged)]
pub enum Structure {
    Graph {
        sources: Vec<i64>,
        targets: Vec<i64>,
        degree: Vec<f32>,
        graph: Vec<i64>,
        sizes: Vec<f32>,
    },
    Grid {
        slots: Vec<i64>,
        geometry: Vec<f32>,
        cells: usize,
    },
}

impl Batch {
    pub fn pack<'a>(inputs: impl IntoIterator<Item = &'a Input>) -> Result<Self> {
        let mut inputs = inputs.into_iter().peekable();
        let first = inputs.peek().ok_or("Empty neural batch.")?;
        let mut structure = match first.topology.inputs() {
            StaticInputs::Graph { .. } => Structure::Graph {
                sources: vec![],
                targets: vec![],
                degree: vec![],
                graph: vec![],
                sizes: vec![],
            },
            StaticInputs::Grid(grid) => Structure::Grid {
                slots: vec![],
                geometry: vec![],
                cells: grid.cells,
            },
        };
        let mut nodes = Vec::new();
        let mut context = Vec::new();
        for (i, input) in inputs.enumerate() {
            nodes.extend_from_slice(&input.features.nodes);
            context.extend_from_slice(&input.features.context);
            match (&mut structure, input.topology.inputs()) {
                (
                    Structure::Graph {
                        sources,
                        targets,
                        degree,
                        graph,
                        sizes,
                    },
                    StaticInputs::Graph {
                        sources: from,
                        targets: to,
                        degree: counts,
                    },
                ) => {
                    let offset = degree.len() as i64;
                    sources.extend(from.iter().map(|s| s + offset));
                    targets.extend(to.iter().map(|t| t + offset));
                    degree.extend(counts.iter().map(|&d| d as f32));
                    graph.extend(std::iter::repeat_n(i as i64, input.vertices()));
                    sizes.push(input.vertices() as f32);
                }
                (
                    Structure::Grid {
                        slots,
                        geometry,
                        cells,
                    },
                    StaticInputs::Grid(grid),
                ) if grid.cells == *cells => {
                    let base = (i * *cells) as i64;
                    slots.extend(grid.slots.iter().map(|s| s + base));
                    geometry.extend_from_slice(&grid.geometry);
                }
                _ => return Err("Mixed model inputs in one neural batch.".into()),
            }
        }
        Ok(Self {
            nodes,
            context,
            structure,
        })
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
    pub fn checked(mut self, layout: &Layout, vertices: usize) -> Result<Self> {
        if self.sites.len() != vertices
            || self.extras.len() != layout.extras.len()
            || self.values.len() != layout.values.len()
            || !self.sites.iter().chain(&self.extras).all(|x| x.is_finite())
        {
            return Err("Invalid neural policy or output shape.".into());
        }
        // ONNX Runtime's float32 tanh can overshoot ±1 by two ULPs.
        // Enforce the exact utility range before caching or backing up.
        for value in &mut self.values {
            if !value.is_finite() || value.abs() > 1. + 2. * f32::EPSILON {
                return Err("Invalid neural seat value.".into());
            }
            *value = value.clamp(-1., 1.);
        }
        Ok(self)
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
