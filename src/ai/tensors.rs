//! Observations stay in vertex order. Only a model's static inputs and
//! their batch offsets depend on how it processes the topology.
use super::{
    grid::{GridInput, GridSpec},
    model::{InputLayout, OutputLayout},
};
use crate::{graph::Graph, Result};
use serde::{Deserialize, Serialize};
use std::{
    hash::{DefaultHasher, Hash, Hasher},
    sync::{Arc, OnceLock},
};

#[derive(PartialEq, Eq, Hash, Serialize, Debug)]
#[serde(untagged)]
pub(super) enum StaticInputs {
    Graph {
        sources: Vec<i64>,
        targets: Vec<i64>,
        degree: Vec<usize>,
    },
    Grid(GridInput),
}

/// The interactive prediction cache needs a hash. Self-play never requests one.
#[derive(Serialize, Debug)]
#[serde(transparent)]
pub struct Topology {
    #[serde(skip)]
    fingerprint: OnceLock<u64>,
    inputs: StaticInputs,
}

impl PartialEq for Topology {
    fn eq(&self, other: &Self) -> bool {
        self.inputs == other.inputs
    }
}
impl Eq for Topology {}

impl Hash for Topology {
    fn hash<H: Hasher>(&self, state: &mut H) {
        self.fingerprint
            .get_or_init(|| {
                let mut h = DefaultHasher::new();
                self.inputs.hash(&mut h);
                h.finish()
            })
            .hash(state);
    }
}

/// Resident storage includes unused vector capacity. Wire sizes only count
/// elements actually transmitted.
fn allocated<T>(values: &Vec<T>) -> usize {
    values.capacity() * size_of::<T>()
}

impl StaticInputs {
    pub fn new(board: &Graph, grid: Option<&GridSpec>) -> Result<Self> {
        if let Some(grid) = grid {
            return Ok(Self::Grid(grid.prepare(board)?));
        }
        let mut sources = Vec::with_capacity(2 * board.edges.len());
        let mut targets = Vec::with_capacity(2 * board.edges.len());
        let mut degree = Vec::with_capacity(board.len());
        for (i, neighbors) in board.neighbors.iter().enumerate() {
            degree.push(neighbors.len());
            for j in neighbors {
                sources.push(j.index() as i64);
                targets.push(i as i64);
            }
        }
        Ok(Self::Graph {
            sources,
            targets,
            degree,
        })
    }

    pub fn vertices(&self) -> usize {
        match self {
            StaticInputs::Graph { degree, .. } => degree.len(),
            StaticInputs::Grid(grid) => grid.slots.len(),
        }
    }

    pub fn bytes(&self) -> usize {
        match self {
            Self::Graph {
                sources,
                targets,
                degree,
            } => allocated(sources) + allocated(targets) + allocated(degree),
            Self::Grid(grid) => allocated(&grid.slots) + allocated(&grid.geometry),
        }
    }
}

impl Topology {
    pub fn new(board: &Graph, grid: Option<&GridSpec>) -> Result<Arc<Self>> {
        Ok(Self::prepare(StaticInputs::new(board, grid)?))
    }

    pub(super) fn prepare(inputs: StaticInputs) -> Arc<Self> {
        Arc::new(Self {
            fingerprint: OnceLock::new(),
            inputs,
        })
    }

    pub(super) fn inputs(&self) -> &StaticInputs {
        &self.inputs
    }

    pub fn vertices(&self) -> usize {
        self.inputs.vertices()
    }

    pub fn bytes(&self) -> usize {
        self.inputs.bytes()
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

impl Features {
    pub fn validate(&self, vertices: usize, inputs: &InputLayout) -> Result<()> {
        if self.nodes.len() != vertices * inputs.vertex.len()
            || self.context.len() != inputs.global.len()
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
    pub(super) fn parts(&self) -> (&StaticInputs, &Features) {
        (self.topology.inputs(), &self.features)
    }

    #[cfg(all(feature = "training", not(target_arch = "wasm32")))]
    pub fn packed_bytes(&self) -> usize {
        let dynamic = 4 * (self.features.nodes.len() + self.features.context.len());
        dynamic
            + match self.topology.inputs() {
                StaticInputs::Graph { sources, .. } => {
                    12 * self.vertices() + 16 * sources.len() + 4
                }
                StaticInputs::Grid(grid) => {
                    size_of_val(grid.slots.as_slice()) + size_of_val(grid.geometry.as_slice())
                }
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

#[derive(Serialize, Deserialize)]
pub struct Batch {
    pub nodes: Vec<f32>,
    pub context: Vec<f32>,
    #[serde(flatten)]
    pub structure: Structure,
}

#[derive(Serialize, Deserialize)]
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
    pub(super) fn pack<'a>(
        inputs: impl IntoIterator<Item = (&'a StaticInputs, &'a Features)>,
    ) -> Result<Self> {
        let mut inputs = inputs.into_iter().peekable();
        let first = inputs.peek().ok_or("Empty neural batch.")?;
        let mut structure = match first.0 {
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
        for (i, (topology, features)) in inputs.enumerate() {
            nodes.extend_from_slice(&features.nodes);
            context.extend_from_slice(&features.context);
            match (&mut structure, topology) {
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
                    graph.extend(std::iter::repeat_n(i as i64, topology.vertices()));
                    sizes.push(topology.vertices() as f32);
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

/// The policy is mandatory. A model omits exactly the heads for which its
/// output layout declares no channels, including pairwiseAhead in solo Go.
#[derive(Clone, Debug, Serialize, Deserialize)]
#[cfg_attr(feature = "view-types", derive(ts_rs::TS), ts(optional_fields))]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Prediction {
    pub sites: Vec<f32>,
    pub extras: Vec<f32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub pairwise_ahead: Option<Vec<f32>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub score_margin_distribution: Option<Vec<f32>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub scores: Option<Vec<f32>>,
}

impl Prediction {
    pub fn checked(self, outputs: &OutputLayout, vertices: usize) -> Result<Self> {
        for (name, head, width) in [
            (
                "pairwiseAhead",
                &self.pairwise_ahead,
                3 * outputs.pairwise_ahead.len(),
            ),
            (
                "scoreMarginDistribution",
                &self.score_margin_distribution,
                outputs.margin_width()?,
            ),
            ("scores", &self.scores, outputs.scores.len()),
        ] {
            match (head, width) {
                (None, 0) => (),
                (None, _) => return Err(format!("Missing neural output '{name}'.")),
                (Some(_), 0) => return Err(format!("Unexpected neural output '{name}'.")),
                (Some(values), _) if values.len() != width => {
                    return Err(format!(
                        "Expected {width} values for neural output '{name}'."
                    ));
                }
                _ => (),
            }
        }
        if self.sites.len() != vertices
            || self.extras.len() != outputs.extras.len()
            || !self.scores.iter().flatten().all(|x| x.is_finite())
            || !self.sites.iter().chain(&self.extras).all(|x| x.is_finite())
        {
            return Err("Invalid neural policy, scores or output shape.".into());
        }
        if let Some(ranks) = &self.pairwise_ahead {
            super::pairwise::validate(ranks, outputs.pairwise_ahead.len())?;
        }
        if let Some(margins) = &self.score_margin_distribution {
            for row in margins.chunks_exact(outputs.score_bins) {
                if row.iter().any(|&p| !(0.0..=1.0).contains(&p))
                    || (row.iter().copied().map(f64::from).sum::<f64>() - 1.).abs() > 1e-4
                {
                    return Err("Invalid scoreMarginDistribution probabilities.".into());
                }
            }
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
