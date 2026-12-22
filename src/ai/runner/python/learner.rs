//! The learner never sees a search plan, replay file, or iteration schedule.
//! Only complete minibatches and neural operations cross this boundary.
use super::{super::game_record::Pick, labels, Packed, Pipe};
use crate::{
    ai::{grid::GridSpec, ports::Ports, Contract},
    Result,
};
use serde::{de::DeserializeOwned, Deserialize, Serialize};
use serde_json::{json, Value};
use std::{collections::BTreeMap, path::Path};

pub struct Session {
    pipe: Pipe,
    pub cuda_devices: u64,
}

/// The runner reconciles optimizer steps and maps opaque group IDs to its
/// own labels. Remaining measurements are published directly as diagnostics.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Diagnostics {
    pub steps: usize,
    pub loss: Option<f64>,
    pub group_weights: Option<BTreeMap<String, f64>>,
    #[serde(flatten)]
    pub measurements: serde_json::Map<String, Value>,
}

impl Diagnostics {
    /// Use the same effective row weights as the learner's reported total.
    pub fn head_loss(&self, name: &str) -> Option<f64> {
        let weight = self.measurements.get("effectiveWeight")?.as_f64()?;
        let sum = self.measurements.get("headSums")?.get(name)?.as_f64()?;
        (weight > 0.).then(|| sum / weight)
    }
}

#[derive(Clone, Copy, Serialize, Deserialize, PartialEq, clap::ValueEnum)]
#[serde(rename_all = "lowercase")]
pub enum ValueTargets {
    Terminal,
    Blend,
    Separate,
}

#[derive(Clone, Copy, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Weights {
    Live,
    Averaged,
}

#[derive(Serialize)]
pub struct Orientation {
    pub order: Vec<usize>,
    pub flips: Vec<usize>,
}

#[derive(Serialize)]
pub struct Step<'a> {
    pub lr: f64,
    pub ownership: f64,
    pub value_targets: ValueTargets,
    pub groups: BTreeMap<&'a str, Vec<usize>>,
    pub orientation: Option<Orientation>,
}

pub struct Learner {
    session: Session,
    ports: Ports,
    extras: usize,
}

impl Session {
    pub fn start(python: &str, device: &str) -> Result<Self> {
        let mut pipe = Pipe::open(python, "learn.py", &["--device", device], None)?;
        let hello: Value = serde_json::from_slice(pipe.exchange(1 << 20)?)
            .map_err(|e| format!("Invalid learner greeting: {e}"))?;
        if hello["protocol"] != "boards-learner-v1" || hello["device"] != device {
            return Err("Incompatible neural training worker.".into());
        }
        let cuda_devices = hello["cudaDevices"]
            .as_u64()
            .ok_or("Missing CUDA device count.")?;
        Ok(Self { pipe, cuda_devices })
    }

    fn send(&mut self, command: Value) -> Result<()> {
        let buffer = &mut self.pipe.buffer;
        buffer.clear();
        buffer.extend(0u64.to_le_bytes());
        serde_json::to_writer(&mut *buffer, &command).map_err(|e| e.to_string())?;
        let n = (buffer.len() - 8) as u64;
        buffer[..8].copy_from_slice(&n.to_le_bytes());
        Ok(())
    }

    fn receive<T: DeserializeOwned>(&mut self) -> Result<T> {
        #[derive(Deserialize)]
        #[serde(rename_all = "lowercase")]
        enum Reply<T> {
            Result(T),
            Error(String),
        }
        match serde_json::from_slice(self.pipe.exchange(64 << 20)?)
            .map_err(|e| format!("Invalid learner response: {e}"))?
        {
            Reply::Result(value) => Ok(value),
            Reply::Error(error) => Err(format!("Neural worker failed: {error}")),
        }
    }

    fn call<T: DeserializeOwned>(&mut self, command: Value) -> Result<T> {
        self.send(command)?;
        self.receive()
    }

    pub fn resolve(
        &mut self,
        network: &Value,
        grid: Option<&GridSpec>,
        ownership: bool,
        temporal: bool,
    ) -> Result<Value> {
        self.call(json!({"op":"resolve","network":network,"grid":grid,"ownership":ownership,"temporal":temporal}))
    }

    pub fn create(
        mut self,
        spec: &Value,
        contract: &Contract,
        seed: u64,
        learning_rate: f64,
        average_decay: f64,
    ) -> Result<Learner> {
        let ports = Ports::learner(contract)?;
        let reply: Value = self.call(json!({"op":"create","spec":spec,"seed":seed,
            "learning_rate":learning_rate,"average_decay":average_decay}))?;
        if reply != json!(ports) {
            return Err("Learner and runner disagree on tensor layout.".into());
        }
        Ok(Learner {
            session: self,
            ports,
            extras: contract.layout.outputs.extras.len(),
        })
    }
}

impl Learner {
    pub fn read_weights(&mut self, path: &Path) -> Result<Value> {
        self.session.call(json!({"op":"read_weights","path":path}))
    }

    pub fn apply_weights(&mut self) -> Result<()> {
        self.session.call(json!({"op":"apply_weights"}))
    }

    pub fn restore(&mut self, path: &Path) -> Result<()> {
        self.session.call(json!({"op":"restore","path":path}))
    }

    pub fn save_state(&mut self, path: &Path) -> Result<()> {
        self.session.call(json!({"op":"save_state","path":path}))
    }

    pub fn freeze(&mut self, weights: Option<Weights>) -> Result<()> {
        self.session.call(json!({"op":"freeze","weights":weights}))
    }

    pub fn metrics(&mut self, reset: bool) -> Result<Diagnostics> {
        self.session.call(json!({"op":"metrics","reset":reset}))
    }

    fn batch<T: DeserializeOwned>(
        &mut self,
        mut command: Value,
        rows: &[Pick],
        supervised: bool,
    ) -> Result<T> {
        let mut batch = Packed::new(
            rows.iter()
                .map(|pick| (&pick.game.topology, &pick.row().features)),
        )?;
        if supervised {
            batch.counts.actions = rows.iter().map(|r| r.row().policy.len()).sum();
        }
        command["counts"] = json!(batch.counts);
        self.session.send(command)?;
        let buf = &mut self.session.pipe.buffer;
        batch.inputs(buf, &self.ports)?;
        if supervised {
            labels::append(buf, &self.ports, &batch, rows, self.extras)?;
        }
        self.session.receive()
    }

    pub fn train_step(&mut self, rows: &[Pick], step: Step) -> Result<()> {
        let mut command = json!(step);
        command["op"] = json!("train_step");
        self.batch(command, rows, true)
    }

    pub fn evaluate(
        &mut self,
        weights: Weights,
        rows: &[Pick],
    ) -> Result<BTreeMap<String, Vec<f64>>> {
        let losses: BTreeMap<String, Vec<f64>> =
            self.batch(json!({"op":"evaluate","weights":weights}), rows, true)?;
        if !losses.contains_key("policy")
            || !losses.contains_key("value")
            || losses.values().any(|v| v.len() != rows.len())
        {
            return Err("Learner losses disagree with the validation batch.".into());
        }
        Ok(losses)
    }

    pub fn save_weights(&mut self, weights: Weights, path: &Path, metadata: Value) -> Result<()> {
        self.session.call(
            json!({"op":"export","format":"pt","weights":weights,"path":path,"metadata":metadata}),
        )
    }

    pub fn export_onnx(
        &mut self,
        weights: Weights,
        path: &Path,
        metadata: Value,
        sample: &[Pick],
    ) -> Result<()> {
        self.batch(json!({"op":"export","format":"onnx","weights":weights,"path":path,"metadata":metadata}), sample, false)
    }
}
