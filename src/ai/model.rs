//! The model contract is shared by the offline runner and interactive hosts.
//! Each game names its observation channels and prediction targets in tensor order.
use super::{grid::GridSpec, GameConfigMatcher};
use crate::Result;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

pub(super) const FORMAT: &str = "boards-model-v3";

pub type EncoderOptions = serde_json::Map<String, Value>;

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(deny_unknown_fields)]
pub struct Layout {
    pub inputs: InputLayout,
    pub outputs: OutputLayout,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(deny_unknown_fields)]
pub struct InputLayout {
    pub vertex: Vec<String>,
    pub global: Vec<String>,
}

/// The policy always has one score per vertex. Only the remaining action
/// names, value channels and optional ownership classes depend on the game.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(deny_unknown_fields)]
pub struct OutputLayout {
    pub extras: Vec<String>,
    /// One scalar per entry, or a distribution over the named classes.
    pub values: Vec<String>,
    #[serde(
        rename = "valueClasses",
        default,
        skip_serializing_if = "Vec::is_empty"
    )]
    pub value_classes: Vec<String>,
    pub ownership: Vec<String>,
}

impl OutputLayout {
    pub fn value_width(&self) -> Result<usize> {
        self.values
            .len()
            .checked_mul(self.value_classes.len().max(1))
            .ok_or_else(|| "Value head is too large.".into())
    }
}

/// An encoder can describe the tensors for a game without claiming that a
/// particular network supports it. Only a full model specification can serve a player.
#[derive(Serialize, Deserialize, Clone, PartialEq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Contract {
    pub(super) format: String,
    pub game: String,
    pub rules_revision: usize,
    pub encoder: String,
    #[serde(default, skip_serializing_if = "EncoderOptions::is_empty")]
    pub encoder_options: EncoderOptions,
    pub layout: Layout,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub grid: Option<GridSpec>,
}

/// Public matching information. The UI passes the game-owned predicate back
/// to the rules engine without needing weights or the tensor description.
#[derive(Serialize, Deserialize)]
#[cfg_attr(feature = "view-types", derive(ts_rs::TS))]
#[serde(rename_all = "camelCase")]
pub struct ModelTarget {
    pub game: String,
    pub rules_revision: usize,
    pub encoder: String,
    #[cfg_attr(feature = "view-types", ts(type = "object"))]
    pub game_config_matcher: Value,
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct ModelSpec {
    #[serde(flatten)]
    pub contract: Contract,
    pub game_config_matcher: GameConfigMatcher,
}

impl ModelSpec {
    pub fn read(mut spec: Value) -> Result<Self> {
        let fields = spec
            .as_object_mut()
            .ok_or("Expected a model specification.")?;
        if fields.get("format").and_then(Value::as_str) != Some(FORMAT) {
            return Err(format!("Expected model format {FORMAT}."));
        }
        let network = fields
            .remove("network")
            .ok_or("Missing network description.")?;
        if network["kind"].as_str().is_none_or(str::is_empty) {
            return Err("Missing network kind.".into());
        }
        let matcher = fields
            .remove("gameConfigMatcher")
            .ok_or("Missing gameConfigMatcher.")?;
        let contract: Contract = serde_json::from_value(spec)
            .map_err(|e| format!("Invalid model specification: {e}"))?;
        if contract.game.is_empty()
            || contract.encoder.is_empty()
            || contract.layout.inputs.vertex.is_empty()
            || contract.layout.outputs.extras.last().map(String::as_str) != Some("finish")
            || contract.layout.outputs.values.is_empty()
            || contract.layout.outputs.value_classes.len() == 1
        {
            return Err("Unknown or incomplete model specification.".into());
        }
        contract.layout.outputs.value_width()?;
        if let Some(grid) = &contract.grid {
            grid.shape()?;
        }
        Self::new(contract, matcher)
    }

    pub fn new(contract: Contract, matcher: Value) -> Result<Self> {
        let game_config_matcher = GameConfigMatcher::read(&contract.game, matcher)?;
        Ok(Self {
            contract,
            game_config_matcher,
        })
    }

    pub fn target(&self) -> ModelTarget {
        ModelTarget {
            game: self.contract.game.clone(),
            rules_revision: self.contract.rules_revision,
            encoder: self.contract.encoder.clone(),
            game_config_matcher: json!(self.game_config_matcher),
        }
    }
}
