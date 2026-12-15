//! A small, variable-size CPU policy/value network. The same Rust code runs
//! in training games, native agents and WebAssembly. Python only exports weights.
use crate::Result;
use serde::{Deserialize, Serialize};
use std::{
    collections::{HashMap, VecDeque},
    sync::Arc,
};

pub type Features = [i8; 16];
pub type Input = Vec<Features>;

/// A game owns its encoder contract, the display name and its default weights.
#[derive(Clone, Copy)]
pub struct ModelSpec {
    pub name: &'static str,
    pub encoder: &'static str,
    pub bundled: &'static str,
}

#[derive(Deserialize, Clone)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct Model {
    format: String,
    encoder: String,
    hidden: Vec<[f32; 16]>,
    bias: Vec<f32>,
    policy: Vec<f32>,
    value: Vec<f32>,
    value_bias: f32,
}

impl ModelSpec {
    pub fn load(self, checkpoint: serde_json::Value) -> Result<Model> {
        let data = if checkpoint == "bundled" {
            serde_json::from_str(self.bundled).map_err(|e| format!("Invalid bundled model: {e}"))?
        } else {
            checkpoint
        };
        let encoder = self.encoder;
        let net: Model = serde_json::from_value(data).map_err(|e| format!("Invalid model: {e}"))?;
        if net.format != "boards-pointwise-v1" || net.encoder != encoder {
            return Err(format!(
                "Expected a boards-pointwise-v1 model for {encoder}."
            ));
        }
        let h = net.hidden.len();
        if !(1..=256).contains(&h)
            || [net.bias.len(), net.policy.len(), net.value.len()]
                .iter()
                .any(|&n| n != h)
        {
            return Err("Inconsistent model dimensions.".into());
        }
        if net
            .hidden
            .iter()
            .flatten()
            .chain(&net.bias)
            .chain(&net.policy)
            .chain(&net.value)
            .chain([&net.value_bias])
            .any(|w| !w.is_finite() || w.abs() > 1e6)
        {
            return Err("Invalid model weights.".into());
        }
        Ok(net)
    }
}

impl Model {
    // The hidden layer is pointwise. A feature row always makes the same
    // contribution, even across board sizes. Pooling stays per board.
    fn point(&self, row: Features) -> [f32; 2] {
        let x = row.map(f32::from);
        let mut policy = 0.;
        let mut value = 0.;
        for (k, w) in self.hidden.iter().enumerate() {
            let activation =
                (self.bias[k] + x.iter().zip(w).map(|(a, b)| a * b).sum::<f32>()).max(0.);
            policy += self.policy[k] * activation;
            value += self.value[k] * activation;
        }
        [policy, value]
    }
}

pub struct Prediction {
    pub logits: Vec<f32>,
    /// From the acting seat's perspective, for two-player zero-sum games.
    pub value: f32,
}

#[derive(Default, Serialize, Debug)]
pub struct Metrics {
    pub batches: u64,
    pub evaluated: u64,
    pub hits: u64,
}

/// An instance owns one immutable checkpoint. Inputs are compared exactly,
/// and hits return raw scores before legality, search priors or noise.
pub struct Inference {
    model: Model,
    rows: HashMap<Features, [f32; 2]>,
    cache: HashMap<Arc<[Features]>, Arc<Prediction>>,
    order: VecDeque<Arc<[Features]>>,
    vertices: usize,
    capacity: usize,
    pub metrics: Metrics,
}

impl Inference {
    pub fn new(model: Model, capacity: usize) -> Self {
        Self {
            model,
            capacity,
            vertices: 0,
            rows: HashMap::new(),
            cache: HashMap::new(),
            order: VecDeque::new(),
            metrics: Metrics::default(),
        }
    }

    fn forward(&mut self, board: &[Features]) -> Arc<Prediction> {
        let mut logits = Vec::with_capacity(board.len());
        let mut total = 0.;
        for &row in board {
            let [policy, value] = if self.capacity == 0 {
                self.model.point(row)
            } else {
                // Bound the small row cache independently from the board
                // predictions. Entries belong to this immutable model.
                if self.rows.len() >= 16_384 {
                    self.rows.clear();
                }
                *self
                    .rows
                    .entry(row)
                    .or_insert_with(|| self.model.point(row))
            };
            logits.push(policy);
            total += value;
        }
        Arc::new(Prediction {
            logits,
            value: libm::tanhf(self.model.value_bias + total / (board.len() as f32).sqrt()),
        })
    }

    pub fn batch(&mut self, inputs: Vec<Input>) -> Vec<Arc<Prediction>> {
        let mut evaluated = false;
        let mut outputs = Vec::with_capacity(inputs.len());
        for input in inputs {
            if let Some(output) = self.cache.get(input.as_slice()) {
                self.metrics.hits += 1;
                outputs.push(Arc::clone(output));
                continue;
            }
            evaluated = true;
            self.metrics.evaluated += 1;
            let value = self.forward(&input);
            if input.len() <= self.capacity {
                while self.vertices + input.len() > self.capacity {
                    let oldest = self.order.pop_front().unwrap();
                    self.vertices -= oldest.len();
                    self.cache.remove(&oldest);
                }
                self.vertices += input.len();
                let key: Arc<[Features]> = input.into();
                self.order.push_back(Arc::clone(&key));
                self.cache.insert(key, Arc::clone(&value));
            }
            outputs.push(value);
        }
        self.metrics.batches += u64::from(evaluated);
        outputs
    }
}
