//! Resident predictors and learners share tensor packing and pipe ownership.
mod labels;
mod learner;
mod pack;
pub use learner::{Diagnostics, Learner, Orientation, Session, Step, ValueTargets, Weights};
mod pipe;
mod process;

use crate::{
    ai::{
        tensors::{Input, Prediction},
        ModelSpec,
    },
    Result,
};
use pack::Packed;
use pipe::Pipe;
use serde::Deserialize;
use serde_json::Value;
use std::{num::NonZeroU64, sync::Arc};

#[derive(Deserialize)]
struct Hello {
    protocol: String,
    device: String,
    #[serde(flatten)]
    model: Manifest,
}

#[derive(Deserialize, PartialEq)]
struct Manifest {
    ports: Value,
    spec: Value,
    runtime: String,
}

pub struct Model {
    pub spec: ModelSpec,
    ports: crate::ai::ports::Ports,
    pub runtime: String,
}

pub struct Predictor(Pipe);

impl Predictor {
    /// Start the processes together so model loading overlaps. Check every
    /// greeting before publishing a shared queue or starting any games.
    pub fn start(
        python: &str,
        path: &str,
        devices: impl Iterator<Item = String>,
        timeout: Option<NonZeroU64>,
    ) -> Result<(Vec<(String, Self)>, Model)> {
        let mut workers = Vec::new();
        for device in devices {
            let pipe = Pipe::open(python, "serve.py", &[path, "--device", &device], timeout)?;
            workers.push((device, Self(pipe)));
        }
        let mut manifest = None;
        for (device, worker) in &mut workers {
            let bytes = worker
                .0
                .exchange(16 << 20)
                .map_err(|e| format!("Loading {path} on {device} failed. {e}"))?;
            let hello: Hello =
                serde_json::from_slice(bytes).map_err(|e| format!("Bad model header: {e}"))?;
            if hello.protocol != "boards-batch-v2" || hello.device != *device {
                return Err("Incompatible inference worker.".into());
            }
            if manifest.as_ref().is_some_and(|m| *m != hello.model) {
                return Err("Inference workers disagree on the model specification.".into());
            }
            manifest = Some(hello.model);
        }
        let manifest = manifest.ok_or("No inference workers.")?;
        let spec = ModelSpec::read(manifest.spec)?;
        let ports = crate::ai::ports::Ports::new(&spec.contract)?;
        if manifest.ports != serde_json::json!(ports) {
            return Err("Inference worker and runner disagree on tensor layout.".into());
        }
        let model = Model {
            spec,
            ports,
            runtime: manifest.runtime,
        };
        Ok((workers, model))
    }

    pub fn forward(
        &mut self,
        model: &Model,
        inputs: &[Arc<Input>],
    ) -> Result<Vec<Arc<Prediction>>> {
        let batch = Packed::new(inputs.iter().map(|input| input.parts()))?;
        let (b, n) = (batch.counts.boards, batch.counts.vertices);
        self.0.buffer.clear();
        for length in [b, n, batch.counts.edges] {
            self.0.buffer.extend((length as u64).to_le_bytes());
        }
        batch.inputs(&mut self.0.buffer, &model.ports)?;
        let outputs = &model.spec.contract.layout.outputs;
        let extras = outputs.extras.len();
        let values = outputs.value_width()?;
        let expected = (n + b * (extras + values)) * 4;
        let payload = self.0.exchange(expected)?;
        if payload.len() != expected {
            return Err("Prediction size does not match the batch.".into());
        }
        let slice = |start: usize, len: usize| {
            payload[start * 4..(start + len) * 4]
                .as_chunks::<4>()
                .0
                .iter()
                .map(|v| f32::from_le_bytes(*v))
                .collect()
        };
        let mut offset = 0;
        inputs
            .iter()
            .enumerate()
            .map(|(i, input)| {
                let prediction = Prediction {
                    sites: slice(offset, input.vertices()),
                    extras: slice(n + i * extras, extras),
                    values: slice(n + b * extras + i * values, values),
                };
                let prediction = prediction.checked(outputs, input.vertices())?;
                offset += input.vertices();
                Ok(Arc::new(prediction))
            })
            .collect()
    }
}
