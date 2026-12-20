//! Resident predictors and learners share tensor packing and pipe ownership.
mod labels;
mod learner;
mod pack;
pub use labels::{Sample, Target};
pub use learner::{Learner, Orientation, Session, Step, ValueTargets, Weights};
mod pipe;
mod process;

use crate::{
    ai::{
        tensors::{Input, Prediction},
        Contract,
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
    ports: Value,
    spec: Value,
    digest: String,
    runtime: String,
    device: String,
}

pub struct Model {
    pub contract: Contract,
    ports: crate::ai::ports::Ports,
    pub digest: String,
    pub runtime: String,
    pub device: String,
}

pub struct Predictor(Pipe);

impl Predictor {
    pub fn start(
        python: &str,
        path: &str,
        device: &str,
        timeout: Option<NonZeroU64>,
    ) -> Result<(Self, Model)> {
        let mut server = Pipe::open(python, "serve.py", &[path, "--device", device], timeout)?;
        let bytes = server
            .exchange(16 << 20)
            .map_err(|e| format!("Loading {path} failed. {e}"))?;
        let hello: Hello =
            serde_json::from_slice(bytes).map_err(|e| format!("Bad model header: {e}"))?;
        if hello.protocol != "boards-batch-v2" || hello.device != device {
            return Err("Incompatible inference worker.".into());
        }
        let contract = Contract::read(hello.spec)?;
        let ports = crate::ai::ports::Ports::new(&contract)?;
        if hello.ports != serde_json::json!(ports) {
            return Err("Inference worker and runner disagree on tensor layout.".into());
        }
        let model = Model {
            contract,
            ports,
            digest: hello.digest,
            runtime: hello.runtime,
            device: hello.device,
        };
        Ok((Self(server), model))
    }

    pub fn forward(
        &mut self,
        model: &Model,
        inputs: &[Arc<Input>],
    ) -> Result<Vec<Arc<Prediction>>> {
        let batch = Packed::new(inputs.iter().map(AsRef::as_ref))?;
        let (b, n) = (batch.counts.boards, batch.counts.vertices);
        self.0.buffer.clear();
        for length in [b, n, batch.counts.edges] {
            self.0.buffer.extend((length as u64).to_le_bytes());
        }
        batch.inputs(&mut self.0.buffer, &model.ports)?;
        let layout = &model.contract.layout;
        let extras = layout.extras.len();
        let values = layout.values.len();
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
                let prediction = prediction.checked(layout, input.vertices())?;
                offset += input.vertices();
                Ok(Arc::new(prediction))
            })
            .collect()
    }
}
