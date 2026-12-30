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

/// The enclosing file determines which grammar applies. A saved run
/// contains the same compiled predicates as the exported model.
pub(crate) enum MatcherInput {
    Model(Value),
    #[cfg(all(feature = "training", not(target_arch = "wasm32")))]
    Declaration(Value),
}

impl GameConfigMatcher {
    /// Model files and discovery requests accept only resolved predicates.
    pub fn read(game: &str, value: Value) -> Result<Self> {
        MatcherInput::Model(value).parse(game)
    }
}

impl MatcherInput {
    pub fn parse(self, game: &str) -> Result<GameConfigMatcher> {
        let result = match game.parse::<GameId>() {
            Ok(GameId::Go) => match self {
                Self::Model(value) => go::ModelMatcher::read(value),
                #[cfg(all(feature = "training", not(target_arch = "wasm32")))]
                Self::Declaration(value) => go::ModelMatcher::compile(value),
            }
            .map(|m| GameConfigMatcher::Go(Box::new(m))),
            Ok(GameId::Othello) => {
                let value = match self {
                    Self::Model(value) => value,
                    #[cfg(all(feature = "training", not(target_arch = "wasm32")))]
                    Self::Declaration(value) => value,
                };
                othello::ModelMatcher::read(value).map(GameConfigMatcher::Othello)
            }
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
