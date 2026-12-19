//! One local pipe exchange per batch. The Python process owns the loaded
//! weights, device and network. Rust knows only the flat tensor contract.
mod process;
use crate::{
    ai::{
        tensors::{Batch, Input, Prediction},
        Contract,
    },
    Result,
};
use process::Process;
use serde::Deserialize;
use serde_json::Value;
use std::{
    io::{BufReader, Read, Write},
    num::NonZeroU64,
    path::Path,
    process::{ChildStdin, ChildStdout, Command, Stdio},
    sync::Arc,
};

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

pub struct Python {
    process: Process,
    input: ChildStdin,
    output: BufReader<ChildStdout>,
    buffer: Vec<u8>,
}

fn floats(dest: &mut Vec<u8>, values: &[f32]) {
    dest.extend(values.iter().copied().flat_map(f32::to_le_bytes));
}

fn indices(dest: &mut Vec<u8>, values: &[i64]) {
    dest.extend(values.iter().copied().flat_map(i64::to_le_bytes));
}

impl Python {
    pub fn start(
        python: &str,
        path: &str,
        device: &str,
        timeout: Option<NonZeroU64>,
    ) -> Result<(Self, Model)> {
        let script = Path::new(env!("CARGO_MANIFEST_DIR")).join("training/serve.py");
        let mut child = Command::new(python)
            .arg("-B")
            .arg(script)
            .arg(path)
            .args(["--device", device])
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .spawn()
            .map_err(|e| format!("Cannot launch '{python}' for {path}: {e}"))?;
        let output = BufReader::new(child.stdout.take().unwrap());
        let mut server = Self {
            input: child.stdin.take().unwrap(),
            process: Process::new(child, timeout),
            output,
            buffer: vec![],
        };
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
        Ok((server, model))
    }

    fn exchange(&mut self, limit: usize) -> Result<&[u8]> {
        self.process.exchange(|| {
            // The worker sends its hello before waiting for an input batch.
            self.input
                .write_all(&self.buffer)
                .map_err(|e| format!("Cannot send inference batch: {e}"))?;
            let mut size = [0; 8];
            self.output
                .read_exact(&mut size)
                .map_err(|e| format!("Inference worker stopped: {e}"))?;
            let size = u64::from_le_bytes(size);
            if size > limit as u64 {
                return Err("Oversized inference reply.".into());
            }
            self.buffer.resize(size as usize, 0);
            self.output
                .read_exact(&mut self.buffer)
                .map_err(|e| format!("Incomplete prediction: {e}"))
        })?;
        Ok(&self.buffer)
    }

    pub fn forward(
        &mut self,
        model: &Model,
        inputs: &[Arc<Input>],
    ) -> Result<Vec<Arc<Prediction>>> {
        use crate::ai::tensors::Structure;
        let batch = Batch::pack(inputs.iter().map(AsRef::as_ref))?;
        let b = inputs.len();
        let n = inputs.iter().map(|x| x.vertices()).sum::<usize>();
        let edges = match &batch.structure {
            Structure::Graph { sources, .. } => sources.len(),
            Structure::Grid { .. } => 0,
        };
        self.buffer.clear();
        for length in [b, n, edges] {
            self.buffer.extend((length as u64).to_le_bytes());
        }
        use Structure::{Graph, Grid};
        for port in &model.ports.inputs {
            let key = (port.name.as_str(), &batch.structure);
            match key {
                ("nodes", _) => floats(&mut self.buffer, &batch.nodes),
                ("context", _) => floats(&mut self.buffer, &batch.context),
                ("slots", Grid { slots, .. }) => indices(&mut self.buffer, slots),
                ("geometry", Grid { geometry, .. }) => floats(&mut self.buffer, geometry),
                ("sources", Graph { sources, .. }) => indices(&mut self.buffer, sources),
                ("targets", Graph { targets, .. }) => indices(&mut self.buffer, targets),
                ("graph", Graph { graph, .. }) => indices(&mut self.buffer, graph),
                ("degree", Graph { degree, .. }) => floats(&mut self.buffer, degree),
                ("sizes", Graph { sizes, .. }) => floats(&mut self.buffer, sizes),
                _ => return Err(format!("Missing input {}", port.name)),
            }
        }
        let layout = &model.contract.layout;
        let extras = layout.extras.len();
        let values = layout.values.len();
        let expected = (n + b * (extras + values)) * 4;
        let payload = self.exchange(expected)?;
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
