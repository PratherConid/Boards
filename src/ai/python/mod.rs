//! Native inference for the server and the offline runner. Only the runner
//! owns learning, supervised labels and experiment configuration.
pub(super) mod pack;
#[cfg(feature = "training")]
mod pipe;
mod server;

use crate::{
    ai::{tensors::Prediction, ModelSpec, OutputLayout},
    Result,
};
use pack::Packed;
#[cfg(feature = "training")]
pub(super) use pipe::Pipe;
use serde::Deserialize;
use serde_json::Value;
pub(crate) use server::{Resident, Server};

fn spawn(python: &str, script: &std::path::Path, args: &[&str]) -> Result<std::process::Child> {
    let mut command = std::process::Command::new(python);
    super::process::spawn(command.arg("-B").arg(script).args(args))
        .map_err(|e| format!("{}: {e}", script.display()))
}

#[cfg(feature = "training")]
use {
    crate::ai::tensors::Input,
    std::{num::NonZeroU64, path::Path, sync::Arc},
};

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

impl Hello {
    fn read(bytes: &[u8], device: &str) -> Result<Manifest> {
        let hello: Hello =
            serde_json::from_slice(bytes).map_err(|e| format!("Bad model header: {e}"))?;
        if hello.protocol != "boards-batch-v2" || hello.device != device {
            return Err("Incompatible inference worker.".into());
        }
        Ok(hello.model)
    }
}

#[cfg(feature = "training")]
pub struct Predictor(Pipe);

#[cfg(feature = "training")]
impl Predictor {
    /// Start the processes together so model loading overlaps. Check every
    /// greeting before publishing a shared queue or starting any games.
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
                .0
                .exchange(16 << 20)
                .and_then(|bytes| Hello::read(bytes, device))
                .map_err(|e| format!("Loading {path} on {device} failed. {e}"))?;
            if manifest.as_ref().is_some_and(|m| *m != model) {
                return Err("Inference workers disagree on the model specification.".into());
            }
            manifest = Some(model);
        }
        let manifest = manifest.ok_or("No inference workers.")?;
        Ok((workers, manifest.validate()?))
    }

    pub fn forward(
        &mut self,
        model: &Model,
        inputs: &[Arc<Input>],
    ) -> Result<Vec<Arc<Prediction>>> {
        let batch = Packed::new(inputs.iter().map(|input| input.parts()))?;
        let reply = model.encode(batch, &mut self.0.buffer)?;
        let data = self.0.exchange(reply.bytes)?;
        reply.decode(data, inputs.iter().map(|input| input.vertices()))
    }
}

/// The policy has one site per vertex. Each other output occupies one
/// fixed-width row per board, with all rows of a head stored together.
#[derive(Clone, Copy)]
struct Head {
    offset: usize,
    width: usize,
}

struct Reply<'a> {
    layout: &'a OutputLayout,
    extras: Head,
    ranks: Head,
    margins: Head,
    scores: Head,
    bytes: usize,
}

impl Model {
    /// Both transports use the same batch, reply bound and validation.
    fn encode(&self, batch: Packed, buffer: &mut Vec<u8>) -> Result<Reply<'_>> {
        let counts = &batch.counts;
        buffer.clear();
        for length in [counts.boards, counts.vertices, counts.edges] {
            buffer.extend((length as u64).to_le_bytes());
        }
        batch.inputs(buffer, &self.ports)?;
        let layout = &self.spec.contract.layout.outputs;
        let mut offset = counts.vertices;
        let mut head = |width| {
            let plane = Head { offset, width };
            offset += counts.boards * width;
            plane
        };
        Ok(Reply {
            layout,
            extras: head(layout.extras.len()),
            margins: head(layout.margin_width()?),
            ranks: head(3 * layout.pairwise_ahead.len()),
            scores: head(layout.scores.len()),
            bytes: offset * 4,
        })
    }
}

impl Reply<'_> {
    fn decode<T: From<Prediction>>(
        self,
        payload: &[u8],
        sizes: impl Iterator<Item = usize>,
    ) -> Result<Vec<T>> {
        if payload.len() != self.bytes {
            return Err("Prediction size does not match the batch.".into());
        }
        let (values, _) = payload.as_chunks::<4>();
        let slice = |start: usize, len: usize| {
            values[start..start + len]
                .iter()
                .copied()
                .map(f32::from_le_bytes)
                .collect()
        };
        let mut offset = 0;
        sizes
            .enumerate()
            .map(|(i, vertices)| {
                let row = |head: Head| slice(head.offset + i * head.width, head.width);
                let optional = |head: Head| (head.width > 0).then(|| row(head));
                let prediction = Prediction {
                    sites: slice(offset, vertices),
                    extras: row(self.extras),
                    pairwise_ahead: optional(self.ranks),
                    score_margin_distribution: optional(self.margins),
                    scores: optional(self.scores),
                };
                offset += vertices;
                prediction.checked(self.layout, vertices).map(T::from)
            })
            .collect()
    }
}
