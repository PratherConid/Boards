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

enum Input {
    Model,
    #[cfg(all(feature = "training", not(target_arch = "wasm32")))]
    Training,
}

impl GameConfigMatcher {
    /// Model files and discovery requests accept only resolved predicates.
    pub fn read(game: &str, value: Value) -> Result<Self> {
        Self::parse(game, value, Input::Model)
    }

    /// Only the training configuration can contain instructions to build a matcher.
    #[cfg(all(feature = "training", not(target_arch = "wasm32")))]
    pub fn compile(game: &str, value: Value) -> Result<Self> {
        Self::parse(game, value, Input::Training)
    }

    fn parse(game: &str, value: Value, input: Input) -> Result<Self> {
        let result = match game.parse::<GameId>() {
            Ok(GameId::Go) => match input {
                Input::Model => go::ModelMatcher::read(value),
                #[cfg(all(feature = "training", not(target_arch = "wasm32")))]
                Input::Training => go::ModelMatcher::compile(value),
            }
            .map(|m| Self::Go(Box::new(m))),
            Ok(GameId::Othello) => othello::ModelMatcher::read(value).map(Self::Othello),
            _ => return Err(format!("No network matcher registered for {game}.")),
        };
        result.map_err(|e| format!("Invalid {game} gameConfigMatcher: {e}"))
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
