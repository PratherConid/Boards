//! Ordered wire tensors, also used to inspect named ONNX ports.
//! Optional means the exporter may prune an unused input, never a pipe field.
use super::{grid::Shape, model::Layout, Contract};
use crate::Result;
use serde::{Deserialize, Serialize};
use std::sync::LazyLock;

#[derive(Deserialize)]
#[serde(untagged)]
enum Width {
    Fixed(usize),
    Field(String),
}

#[derive(Serialize, Deserialize)]
pub struct Tensor<D = usize> {
    pub name: String,
    pub dtype: String,
    pub axis: String,
    pub dims: Vec<D>,
    #[serde(default)]
    pub optional: bool,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Schema {
    common: Vec<Tensor<Width>>,
    graph: Vec<Tensor<Width>>,
    membership: Vec<Tensor<Width>>,
    grid: Vec<Tensor<Width>>,
    inference: Vec<Tensor<Width>>,
    board_heads: Vec<Tensor<Width>>,
    #[cfg(all(feature = "training", not(target_arch = "wasm32")))]
    supervision: Vec<Tensor<Width>>,
    horizons: [(String, f64); 3],
}

#[derive(Serialize)]
pub struct Ports {
    pub inputs: Vec<Tensor>,
    pub outputs: Vec<Tensor>,
}

static SCHEMA: LazyLock<Schema> = LazyLock::new(|| {
    serde_json::from_str(include_str!("tensors.json")).expect("embedded tensor schema")
});

#[cfg(all(feature = "training", not(target_arch = "wasm32")))]
pub(super) fn horizons() -> &'static [(String, f64); 3] {
    &SCHEMA.horizons
}

impl Ports {
    pub fn new(model: &Contract) -> Result<Self> {
        let schema = &*SCHEMA;
        let dimensions = Dimensions {
            layout: &model.layout,
            grid: model.grid.as_ref().map(|g| g.shape()).transpose()?,
            lookaheads: 0,
        };
        let mut inputs: Vec<_> = schema.common.iter().collect();
        if model.grid.is_some() {
            inputs.extend(&schema.grid);
        } else {
            inputs.extend(&schema.graph);
            inputs.extend(&schema.membership);
        }
        Ok(Self {
            inputs: inputs
                .into_iter()
                .map(|p| dimensions.resolve(p))
                .collect::<Result<_>>()?,
            outputs: dimensions.with_heads(&schema.inference)?,
        })
    }
}

/// The runner chooses labels once per learner. They are outside the
/// inference contract shared by interactive engines, self-play and ONNX.
#[cfg(all(feature = "training", not(target_arch = "wasm32")))]
pub(super) fn supervision(
    model: &Contract,
    heads: &super::targets::NetworkHeads,
) -> Result<Vec<Tensor>> {
    let dimensions = Dimensions {
        layout: &model.layout,
        grid: None,
        lookaheads: heads.future_plies.len(),
    };
    let mut labels = dimensions.with_heads(&SCHEMA.supervision)?;
    labels.retain(|p| match p.name.as_str() {
        "scoreMargins" => model.layout.outputs.margin_bins() > 0,
        "utilities" | "utilityMask" => heads.utility,
        "occupancyMask" => !heads.future_plies.is_empty(),
        "varianceTime" => heads.variance_time,
        "temporalScores" | "hasTemporalScores" => heads.temporal_score,
        _ => true,
    });
    if model.grid.is_some() {
        // CNNs need the vertex-to-board map only for spatial supervision.
        for port in &SCHEMA.membership {
            labels.push(dimensions.resolve(port)?);
        }
    }
    Ok(labels)
}

struct Dimensions<'a> {
    layout: &'a Layout,
    grid: Option<Shape>,
    lookaheads: usize,
}

impl Dimensions<'_> {
    fn resolve(&self, port: &Tensor<Width>) -> Result<Tensor> {
        let layout = self.layout;
        let mut dims = vec![];
        for width in &port.dims {
            dims.push(match width {
                Width::Fixed(n) => *n,
                Width::Field(field) => match field.as_str() {
                    "inputs.vertex" => layout.inputs.vertex.len(),
                    "inputs.global" => layout.inputs.global.len(),
                    "outputs.extras" => layout.outputs.extras.len(),
                    "outputs.pairwiseAhead" => layout.outputs.pairwise_ahead.len(),
                    "outputs.utilities" => layout.outputs.utilities.len(),
                    "outputs.scoreBins" => layout.outputs.score_bins,
                    "outputs.scores" => layout.outputs.scores.len(),
                    "outputs.ownership" => layout.outputs.ownership.len(),
                    "occupancyClasses" => layout.outputs.occupancy_colors + 1,
                    "horizons" => SCHEMA.horizons.len(),
                    "lookaheads" => self.lookaheads,
                    "cells" => self.grid.ok_or("Missing grid")?.cells,
                    "channels" => self.grid.ok_or("Missing grid")?.channels,
                    _ => return Err(format!("Unknown dimension {field}")),
                },
            });
        }
        Ok(Tensor {
            name: port.name.clone(),
            dtype: port.dtype.clone(),
            axis: port.axis.clone(),
            dims,
            optional: port.optional,
        })
    }

    // Board heads are both inference outputs and training labels.
    // A zero-width head has neither a tensor nor a target. Inputs keep their axes.
    fn with_heads(&self, base: &[Tensor<Width>]) -> Result<Vec<Tensor>> {
        let mut ports = base
            .iter()
            .chain(&SCHEMA.board_heads)
            .map(|p| self.resolve(p))
            .collect::<Result<Vec<_>>>()?;
        ports.retain(|p| !p.dims.contains(&0));
        Ok(ports)
    }
}
