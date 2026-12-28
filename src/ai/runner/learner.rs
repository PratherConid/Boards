//! The learner never sees a search plan, replay file, or iteration schedule.
//! Only complete minibatches and neural operations cross this boundary.
mod labels;
use super::game_record::Pick;
use crate::{
    ai::{
        ports::{self, Ports, Tensor},
        python::{pack::Packed, Pipe},
        targets::{AuxiliaryTargets, NetworkHeads},
        Contract,
    },
    Result,
};
use serde::{de::DeserializeOwned, Deserialize, Serialize};
use serde_json::{json, Value};
use std::{collections::BTreeMap, path::Path};

pub struct Session {
    pipe: Pipe,
    pub cuda_devices: u64,
}

/// The runner checks the optimizer step count and publishes the remaining diagnostics.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Diagnostics {
    pub steps: usize,
    pub loss: Option<f64>,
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

#[derive(Clone, Copy, Default, Serialize, Deserialize, PartialEq, clap::ValueEnum)]
#[serde(rename_all = "lowercase")]
#[value(rename_all = "lower")]
pub enum Optimizer {
    #[default]
    Sgd,
    AdamW,
}

/// One row's placement and orientation, in grid axis order (x fastest).
#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct GridTransform {
    /// Source axis for each output axis, followed by optional reflection.
    pub order: Vec<usize>,
    pub flips: Vec<bool>,
    /// Linear cell shift before orientation.
    pub offset: usize,
}

#[derive(Default)]
pub struct TrainingBatch<'a> {
    pub rows: Vec<Pick<'a>>,
    /// Empty for canonical inputs, otherwise one transform per row.
    pub grid_transforms: Vec<GridTransform>,
}

#[derive(Serialize)]
pub struct Init<'a> {
    pub spec: &'a Value,
    pub seed: u64,
    pub optimizer: Optimizer,
    pub learning_rate: f64,
    pub gradient_clip: f64,
    pub weight_decay: f64,
    pub bias_decay: f64,
    pub average_decay: f64,
    pub loss: LossConfig<'a>,
}

/// Fixed for a learner session and shared by fitting and validation.
#[derive(Serialize)]
pub struct LossConfig<'a> {
    pub policy_log_factor: f64,
    pub policy_weight: f64,
    pub ownership: f64,
    pub value_targets: ValueTargets,
    pub separate_value_weights: [f64; 4],
    pub scalar_score_weight: f64,
    pub score_pdf: f64,
    pub score_cdf: f64,
    pub score_margin_pdf: f64,
    pub score_margin_cdf: f64,
    pub auxiliary_targets: Option<&'a AuxiliaryTargets>,
}

pub struct Learner {
    session: Session,
    ports: Ports,
    supervision: Vec<Tensor>,
    extras: usize,
    policy_count: usize,
}

impl Session {
    pub fn start(python: &str, device: &str) -> Result<Self> {
        let script = super::project_root().join("training/learn.py");
        let mut pipe = Pipe::open(python, &script, &["--device", device], None)?;
        let hello: Value = serde_json::from_slice(pipe.exchange(1 << 20)?)
            .map_err(|e| format!("Invalid learner greeting: {e}"))?;
        if hello["protocol"] != "boards-learner-v2" || hello["device"] != device {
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
        contract: &Contract,
        ownership: bool,
        heads: &NetworkHeads,
    ) -> Result<Value> {
        self.call(json!({
            "op":"resolve", "network":network, "grid":contract.grid, "ownership":ownership,
            "outputs":contract.layout.outputs, "heads":heads,
        }))
    }

    pub fn create(
        mut self,
        contract: &Contract,
        heads: &NetworkHeads,
        init: Init<'_>,
    ) -> Result<Learner> {
        if init.spec["network"]["heads"] != json!(heads) {
            return Err("Training targets disagree with the network's heads. Start a new run to change the heads.".into());
        }
        let ports = Ports::new(contract)?;
        let supervision = ports::supervision(contract, heads)?;
        let mut command = json!(init);
        command["op"] = json!("create");
        command["supervision"] = json!(supervision);
        let reply: Value = self.call(command)?;
        if reply != json!(ports) {
            return Err("Learner and runner disagree on tensor layout.".into());
        }
        Ok(Learner {
            session: self,
            ports,
            supervision,
            extras: contract.layout.outputs.extras.len(),
            policy_count: 1 + heads.future_action_count(),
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

    pub fn restore(&mut self, path: &Path, model: &Path) -> Result<()> {
        self.session
            .call(json!({"op":"restore","path":path,"model":model}))
    }

    pub fn save_state(&mut self, path: &Path, model: &Path, metadata: Value) -> Result<()> {
        self.session.call(json!({"op":"save_state","path":path,
            "model":model,"metadata":metadata}))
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
                .map(|pick| (&pick.game.topology, &pick.row.features)),
        )?;
        if supervised {
            let sizes: Vec<usize> = (0..self.policy_count)
                .map(|k| rows.iter().map(|r| r.policy(k).len()).sum())
                .collect();
            batch.counts.actions = sizes.iter().sum();
            command["policy_sizes"] = json!(sizes);
        }
        command["counts"] = json!(batch.counts);
        self.session.send(command)?;
        let buf = &mut self.session.pipe.buffer;
        batch.inputs(buf, &self.ports)?;
        if supervised {
            labels::append(
                buf,
                &self.supervision,
                &batch,
                rows,
                self.extras,
                self.policy_count,
            )?;
        }
        self.session.receive()
    }

    pub fn train_step(&mut self, batch: &TrainingBatch, lr: f64) -> Result<()> {
        let command = json!({"op":"train_step","lr":lr,"grid_transforms":batch.grid_transforms});
        self.batch(command, &batch.rows, true)
    }

    pub fn evaluate(&mut self, rows: &[Pick]) -> Result<BTreeMap<String, Vec<f64>>> {
        let losses: BTreeMap<String, Vec<f64>> =
            self.batch(json!({"op":"evaluate"}), rows, true)?;
        if !losses.contains_key("policy") || losses.values().any(|v| v.len() != rows.len()) {
            return Err("Learner losses disagree with the validation batch.".into());
        }
        Ok(losses)
    }

    pub fn save_weights(&mut self, path: &Path, metadata: Value) -> Result<()> {
        self.session
            .call(json!({"op":"export","format":"pt","path":path,"metadata":metadata}))
    }

    pub fn export_onnx(&mut self, path: &Path, metadata: Value, sample: &[Pick]) -> Result<()> {
        self.batch(
            json!({"op":"export","format":"onnx","path":path,"metadata":metadata}),
            sample,
            false,
        )
    }
}
