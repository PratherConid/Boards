//! The model contract is shared by the offline runner and interactive hosts.
//! A game supplies its normalized configuration and ordered feature names.
use super::grid::GridSpec;
use crate::Result;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};

pub(super) const FORMAT: &str = "boards-model-v1";

pub type EncoderOptions = serde_json::Map<String, Value>;

/// A game supplies exactly the fields it compares when matching a model.
/// Extra board descriptions must use the same rules as the primary one.
#[derive(Serialize, Deserialize, Clone, Default, PartialEq)]
#[serde(deny_unknown_fields)]
pub struct ModelConfig {
    #[serde(default, skip_serializing_if = "Value::is_null")]
    pub board: Value,
    #[serde(default, skip_serializing_if = "Value::is_null")]
    pub rules: Value,
}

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
    pub(super) format: String,
    pub game: String,
    pub rules_revision: usize,
    pub encoder: String,
    #[serde(default, skip_serializing_if = "EncoderOptions::is_empty")]
    pub encoder_options: EncoderOptions,
    pub layout: Layout,
    pub game_configs: Vec<ModelConfig>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub grid: Option<GridSpec>,
}

impl Contract {
    pub fn read(mut spec: Value) -> Result<Self> {
        let network = spec.as_object_mut().and_then(|s| s.remove("network"));
        network
            .as_ref()
            .and_then(|n| n["kind"].as_str())
            .filter(|s| !s.is_empty())
            .ok_or("Missing network description.")?;
        let contract: Self = serde_json::from_value(spec)
            .map_err(|e| format!("Invalid model specification: {e}"))?;
        if contract.format != FORMAT
            || contract.game.is_empty()
            || contract.encoder.is_empty()
            || contract.game_configs.is_empty()
            || contract.layout.vertex.is_empty()
            || contract.layout.extras.last().map(String::as_str) != Some("finish")
            || contract.layout.values.is_empty()
        {
            return Err("Unknown or incomplete model specification.".into());
        }
        if let Some(grid) = &contract.grid {
            grid.shape()?;
        }
        contract.check_rules()?;
        Ok(contract)
    }

    pub fn check_rules(&self) -> Result<()> {
        if self
            .game_configs
            .iter()
            .any(|c| c.rules != self.game_configs[0].rules)
        {
            return Err("The model's board programs must share the same rules.".into());
        }
        Ok(())
    }

    /// Discovery answers whether a setup is supported. The encoder separately
    /// validates the model's options and exact channel layout when binding.
    pub fn keys(&self) -> Vec<String> {
        self.game_configs
            .iter()
            .map(|config| setup_key(&self.game, self.rules_revision, &self.encoder, config))
            .collect()
    }
}

pub(super) fn setup_key(
    game: &str,
    revision: usize,
    encoder: &str,
    config: &ModelConfig,
) -> String {
    let mut key = json!([FORMAT, game, revision, encoder, config]);
    normalize_numbers(&mut key);
    format!("{:x}", Sha256::digest(key.to_string().as_bytes()))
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
