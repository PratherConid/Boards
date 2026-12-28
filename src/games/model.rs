//! The enclosing ONNX header identifies the game. Always ask that game to
//! parse its own matcher. No trial deserialization or board generation.
use crate::{game::GameId, go, othello, Result};
use serde_json::Value;

#[derive(Clone, serde::Serialize)]
#[serde(untagged)]
pub enum GameConfigMatcher {
    Go(Box<go::ModelMatcher>),
    Othello(othello::ModelMatcher),
}

impl GameConfigMatcher {
    pub fn read(game: &str, value: Value) -> Result<Self> {
        let result = match game.parse::<GameId>() {
            Ok(GameId::Go) => go::ModelMatcher::read(value).map(|m| Self::Go(Box::new(m))),
            Ok(GameId::Othello) => othello::ModelMatcher::read(value).map(Self::Othello),
            _ => return Err(format!("No network matcher registered for {game}.")),
        };
        result.map_err(|e| format!("Invalid {game} gameConfigMatcher: {e}"))
    }
}

#[cfg(all(feature = "training", not(target_arch = "wasm32")))]
impl crate::ai::ModelSpec {
    pub fn training_layout(&self) -> Result<crate::ai::TrainingLayout> {
        match &self.game_config_matcher {
            GameConfigMatcher::Go(m) => m.training_layout(&self.contract),
            GameConfigMatcher::Othello(_) => Ok(othello::Othello::TRAINING_LAYOUT),
        }
    }
}

#[cfg(all(feature = "training", not(target_arch = "wasm32")))]
impl crate::game_generator::GameConfigGenerator {
    /// Only games with neural encoders need to prove model coverage over a generator.
    pub fn describe(&self, request: crate::ai::ModelRequest<'_>) -> Result<crate::ai::Contract> {
        match self {
            Self::Go(g) => g.describe(request),
            Self::Othello(g) => g.describe(request),
            _ => Err(format!("No neural encoder for {}.", self.game())),
        }
    }
}
