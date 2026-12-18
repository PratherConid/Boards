//! Ordered wire tensors, also used to inspect named ONNX ports.
//! Optional means the exporter may prune an unused input, never a pipe field.
use super::Contract;
use crate::Result;
use serde::{Deserialize, Serialize};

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
    grid: Vec<Tensor<Width>>,
    outputs: Vec<Tensor<Width>>,
}

#[derive(Serialize)]
pub struct Ports {
    pub inputs: Vec<Tensor>,
    pub outputs: Vec<Tensor>,
}

impl Ports {
    pub fn new(model: &Contract) -> Result<Self> {
        let schema: Schema =
            serde_json::from_str(include_str!("tensors.json")).expect("embedded tensor schema");
        let layout = &model.layout;
        let grid = model.grid.as_ref().map(|g| g.shape()).transpose()?;
        let resolve = |port: Tensor<Width>| {
            let mut dims = vec![];
            for width in port.dims {
                dims.push(match width {
                    Width::Fixed(n) => n,
                    Width::Field(field) => match field.as_str() {
                        "vertex" => layout.vertex.len(),
                        "global" => layout.global.len(),
                        "extras" => layout.extras.len(),
                        "values" => layout.values.len(),
                        "cells" => grid.as_ref().ok_or("Missing grid")?.cells,
                        "channels" => grid.as_ref().ok_or("Missing grid")?.channels,
                        _ => return Err(format!("Unknown dimension {field}")),
                    },
                });
            }
            Ok(Tensor {
                name: port.name,
                dtype: port.dtype,
                axis: port.axis,
                dims,
                optional: port.optional,
            })
        };
        let specific = if grid.is_some() {
            schema.grid
        } else {
            schema.graph
        };
        Ok(Self {
            inputs: schema
                .common
                .into_iter()
                .chain(specific)
                .map(resolve)
                .collect::<Result<_>>()?,
            outputs: schema
                .outputs
                .into_iter()
                .map(resolve)
                .collect::<Result<_>>()?,
        })
    }
}
