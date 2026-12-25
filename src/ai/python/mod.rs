//! Native inference for the server and the offline runner. Only the runner
//! owns learning, supervised labels and experiment configuration.
pub(super) mod pack;
mod pipe;
mod process;

use crate::{
    ai::{
        tensors::{Batch, Prediction},
        ModelSpec,
    },
    Result,
};
use pack::Packed;
pub(super) use pipe::Pipe;
use serde::Deserialize;
use serde_json::Value;
use std::{num::NonZeroU64, path::Path};
#[cfg(feature = "training")]
use {crate::ai::tensors::Input, std::sync::Arc};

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
    #[cfg(feature = "training")]
    pub runtime: String,
}

impl Manifest {
    fn validate(self) -> Result<Model> {
        let spec = ModelSpec::read(self.spec)?;
        let ports = crate::ai::ports::Ports::new(&spec.contract)?;
        if self.ports != serde_json::json!(ports) {
            return Err("Inference worker and host disagree on tensor layout.".into());
        }
        Ok(Model {
            spec,
            ports,
            #[cfg(feature = "training")]
            runtime: self.runtime,
        })
    }
}

pub struct Predictor(Pipe);

impl Predictor {
    fn hello(&mut self, device: &str, payload: &[u8]) -> Result<Manifest> {
        let bytes = self.0.exchange_with(16 << 20, payload)?;
        let hello: Hello =
            serde_json::from_slice(bytes).map_err(|e| format!("Bad model header: {e}"))?;
        if hello.protocol != "boards-batch-v2" || hello.device != device {
            return Err("Incompatible inference worker.".into());
        }
        Ok(hello.model)
    }

    /// The server's catalog is a snapshot. Feed the original self-contained
    /// ONNX bytes over the private pipe, even if the file has since changed.
    pub fn from_onnx(
        python: &str,
        script: &Path,
        device: &str,
        bytes: &[u8],
        timeout: Option<NonZeroU64>,
    ) -> Result<(Self, Model)> {
        let mut worker = Self(Pipe::open(
            python,
            script,
            &["--onnx-stdin", "--device", device, "--disable-tf32"],
            timeout,
        )?);
        worker.0.buffer.extend((bytes.len() as u64).to_le_bytes());
        let model = worker.hello(device, bytes)?.validate()?;
        Ok((worker, model))
    }

    /// Start the processes together so model loading overlaps. Check every
    /// greeting before publishing a shared queue or starting any games.
    #[cfg(feature = "training")]
    pub fn start(
        python: &str,
        script: &Path,
        path: &str,
        devices: impl Iterator<Item = String>,
        timeout: Option<NonZeroU64>,
    ) -> Result<(Vec<(String, Self)>, Model)> {
        let mut workers = Vec::new();
        for device in devices {
            let pipe = Pipe::open(python, script, &[path, "--device", &device], timeout)?;
            workers.push((device, Self(pipe)));
        }
        let mut manifest = None;
        for (device, worker) in &mut workers {
            let model = worker
                .hello(device, &[])
                .map_err(|e| format!("Loading {path} on {device} failed. {e}"))?;
            if manifest.as_ref().is_some_and(|m| *m != model) {
                return Err("Inference workers disagree on the model specification.".into());
            }
            manifest = Some(model);
        }
        let manifest = manifest.ok_or("No inference workers.")?;
        Ok((workers, manifest.validate()?))
    }

    #[cfg(feature = "training")]
    pub fn forward(
        &mut self,
        model: &Model,
        inputs: &[Arc<Input>],
    ) -> Result<Vec<Arc<Prediction>>> {
        let batch = Packed::new(inputs.iter().map(|input| input.parts()))?;
        self.evaluate(model, batch, inputs.iter().map(|input| input.vertices()))
    }

    pub fn predict(&mut self, model: &Model, input: Batch) -> Result<Prediction> {
        let batch = Packed::single(input);
        let vertices = batch.counts.vertices;
        let mut results = self.evaluate(model, batch, [vertices].into_iter())?;
        results
            .pop()
            .ok_or_else(|| "Missing neural prediction.".into())
    }

    fn evaluate<T: From<Prediction>>(
        &mut self,
        model: &Model,
        batch: Packed,
        sizes: impl Iterator<Item = usize>,
    ) -> Result<Vec<T>> {
        let (b, n) = (batch.counts.boards, batch.counts.vertices);
        self.0.buffer.clear();
        for length in [b, n, batch.counts.edges] {
            self.0.buffer.extend((length as u64).to_le_bytes());
        }
        batch.inputs(&mut self.0.buffer, &model.ports)?;
        let outputs = &model.spec.contract.layout.outputs;
        let extras = outputs.extras.len();
        let ranks = 3 * outputs.pairwise_ahead.len();
        let utilities = outputs.utilities.len();
        let scores = outputs.scores.len();
        let rank_start = n + b * extras;
        let utility_start = rank_start + b * ranks;
        let score_start = utility_start + b * utilities;
        let expected = (score_start + b * scores) * 4;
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
        sizes
            .enumerate()
            .map(|(i, vertices)| {
                let prediction = Prediction {
                    sites: slice(offset, vertices),
                    extras: slice(n + i * extras, extras),
                    pairwise_ahead: slice(rank_start + i * ranks, ranks),
                    utilities: slice(utility_start + i * utilities, utilities),
                    scores: slice(score_start + i * scores, scores),
                };
                offset += vertices;
                prediction.checked(outputs, vertices).map(T::from)
            })
            .collect()
    }
}
