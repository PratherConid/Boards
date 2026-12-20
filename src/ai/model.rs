//! The model contract is shared by the offline runner and interactive hosts.
//! A game supplies its normalized configuration and ordered feature names.
use super::{grid::GridSpec, GameConfigMatcher};
use crate::Result;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

pub(super) const FORMAT: &str = "boards-model-v2";

pub type EncoderOptions = serde_json::Map<String, Value>;

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(deny_unknown_fields)]
pub struct Layout {
    pub vertex: Vec<String>,
    pub global: Vec<String>,
    pub extras: Vec<String>,
    pub values: Vec<String>,
    pub ownership: Vec<String>,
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
        if contract.format != FORMAT
            || contract.game.is_empty()
            || contract.encoder.is_empty()
            || contract.layout.vertex.is_empty()
            || contract.layout.extras.last().map(String::as_str) != Some("finish")
            || contract.layout.values.is_empty()
        {
            return Err("Unknown or incomplete model specification.".into());
        }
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
