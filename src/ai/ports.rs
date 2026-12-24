//! Ordered wire tensors, also used to inspect named ONNX ports.
//! Optional means the exporter may prune an unused input, never a pipe field.
use super::Contract;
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
struct Schema {
    common: Vec<Tensor<Width>>,
    graph: Vec<Tensor<Width>>,
    membership: Vec<Tensor<Width>>,
    grid: Vec<Tensor<Width>>,
    outputs: Vec<Tensor<Width>>,
    utilities: Tensor<Width>,
    supervision: Vec<Tensor<Width>>,
    horizons: Vec<(String, f64)>,
}

#[derive(Serialize)]
pub struct Ports {
    pub inputs: Vec<Tensor>,
    pub outputs: Vec<Tensor>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub supervision: Vec<Tensor>,
}

static SCHEMA: LazyLock<Schema> = LazyLock::new(|| {
    serde_json::from_str(include_str!("tensors.json")).expect("embedded tensor schema")
});

#[cfg(all(feature = "training", not(target_arch = "wasm32")))]
pub(super) fn horizons() -> &'static [(String, f64)] {
    &SCHEMA.horizons
}

impl Ports {
    pub fn new(model: &Contract) -> Result<Self> {
        Self::resolve(model, false)
    }

    #[cfg(all(feature = "training", not(target_arch = "wasm32")))]
    pub fn learner(model: &Contract) -> Result<Self> {
        Self::resolve(model, true)
    }

    fn resolve(model: &Contract, training: bool) -> Result<Self> {
        let schema = &*SCHEMA;
        let layout = &model.layout;
        let grid = model.grid.as_ref().map(|g| g.shape()).transpose()?;
        let resolve = |port: &Tensor<Width>| {
            let mut dims = vec![];
            for width in &port.dims {
                dims.push(match width {
                    Width::Fixed(n) => *n,
                    Width::Field(field) => match field.as_str() {
                        "inputs.vertex" => layout.inputs.vertex.len(),
                        "inputs.global" => layout.inputs.global.len(),
                        "outputs.extras" => layout.outputs.extras.len(),
                        "outputs.values" => layout.outputs.values.len(),
                        "outputs.utilities" => layout.outputs.utilities.len(),
                        "outputs.valueClasses" if layout.outputs.value_classes.is_empty() => {
                            continue
                        }
                        "outputs.valueClasses" => layout.outputs.value_classes.len(),
                        "horizons" => schema.horizons.len(),
                        "cells" => grid.as_ref().ok_or("Missing grid")?.cells,
                        "channels" => grid.as_ref().ok_or("Missing grid")?.channels,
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
        };
        let mut inputs: Vec<_> = schema.common.iter().collect();
        let mut outputs: Vec<_> = schema.outputs.iter().collect();
        let mut labels = vec![];
        if training {
            labels.extend(&schema.supervision);
        }
        if !layout.outputs.utilities.is_empty() {
            outputs.push(&schema.utilities);
            if training {
                labels.push(&schema.utilities);
            }
        }
        if grid.is_some() {
            inputs.extend(&schema.grid);
            // Ownership loss needs the vertex-to-board mapping even when the
            // CNN's forward pass gets its batch dimension from the grid.
            if training {
                labels.extend(&schema.membership);
            }
        } else {
            inputs.extend(&schema.graph);
            inputs.extend(&schema.membership);
        }
        Ok(Self {
            inputs: inputs.into_iter().map(resolve).collect::<Result<_>>()?,
            supervision: labels.into_iter().map(resolve).collect::<Result<_>>()?,
            outputs: outputs.into_iter().map(resolve).collect::<Result<_>>()?,
        })
    }
}
