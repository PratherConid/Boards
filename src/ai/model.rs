//! The model contract is shared by the offline runner and interactive hosts.
//! A game supplies its normalized configuration and ordered feature names.
use super::grid::GridSpec;
use crate::{game::Info, Result};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(deny_unknown_fields)]
pub struct Layout {
    pub vertex: Vec<String>,
    pub global: Vec<String>,
    pub extras: Vec<String>,
    pub values: Vec<String>,
    pub ownership: Vec<String>,
}

#[derive(Serialize, Deserialize, Clone)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Contract {
    format: String,
    pub game: String,
    pub rules_revision: usize,
    pub encoder: String,
    pub layout: Layout,
    pub game_configs: Vec<Value>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub grid: Option<GridSpec>,
}

impl Contract {
    pub fn new(info: &Info, encoder: &str, layout: Layout, config: Value) -> Self {
        Self {
            format: "boards-model-v1".into(),
            game: info.id.into(),
            rules_revision: info.version,
            encoder: encoder.into(),
            layout,
            game_configs: vec![config],
            grid: None,
        }
    }

    pub fn read(mut spec: Value) -> Result<Self> {
        let network = spec.as_object_mut().and_then(|s| s.remove("network"));
        let kind = network
            .as_ref()
            .and_then(|n| n["kind"].as_str())
            .ok_or("Missing network description.")?;
        let contract: Self = serde_json::from_value(spec)
            .map_err(|e| format!("Invalid model specification: {e}"))?;
        if contract.format != "boards-model-v1"
            || contract.game.is_empty()
            || contract.encoder.is_empty()
            || contract.game_configs.is_empty()
            || contract.game_configs.iter().any(|c| !c.is_object())
            || contract.layout.vertex.is_empty()
            || contract.layout.extras.last().map(String::as_str) != Some("finish")
            || contract.layout.values.is_empty()
        {
            return Err("Unknown or incomplete model specification.".into());
        }
        if (kind == "residual-cnn-v1") != contract.grid.is_some() {
            return Err("A grid is required exclusively for a CNN model.".into());
        }
        if let Some(grid) = &contract.grid {
            if contract.game != "go" {
                return Err("CNN inputs currently support Go only.".into());
            }
            grid.shape()?;
        }
        Ok(contract)
    }

    #[cfg(all(feature = "training", not(target_arch = "wasm32")))]
    pub fn check_grid(&self, board: &crate::graph::Graph, grid: &GridSpec) -> Result<()> {
        if self.game != "go" {
            return Err("CNN inputs currently support Go only.".into());
        }
        grid.check(board)
    }

    /// Use the same equality check even when a server advertises only
    /// opaque keys. A model can explicitly include multiple configurations.
    pub fn keys(&self) -> Vec<String> {
        self.game_configs
            .iter()
            .map(|config| {
                let mut key = json!([
                    &self.format,
                    &self.game,
                    self.rules_revision,
                    &self.encoder,
                    &self.layout,
                    config,
                ]);
                normalize_numbers(&mut key);
                format!("{:x}", Sha256::digest(key.to_string().as_bytes()))
            })
            .collect()
    }
}

// JavaScript serializes 7.0 as 7. Hash those representations identically.
fn normalize_numbers(value: &mut Value) {
    match value {
        Value::Array(list) => list.iter_mut().for_each(normalize_numbers),
        Value::Object(fields) => fields.values_mut().for_each(normalize_numbers),
        Value::Number(n) if n.is_f64() => {
            let x = n.as_f64().unwrap();
            if x.fract() == 0. && x.abs() < 9007199254740992. {
                *value = json!(x as i64);
            }
        }
        _ => (),
    }
}
