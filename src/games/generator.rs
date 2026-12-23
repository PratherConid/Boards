//! Training-only dispatch. The source recipe determines the game.
use crate::{
    ai::GameConfigMatcher,
    game::{GameId, Sampler},
    go, Result,
};
use serde_json::Value;

pub(crate) enum GameConfigGenerator {
    Go(go::ConfigGenerator),
}

impl GameConfigGenerator {
    pub fn read(config: &Value, value: Value) -> Result<Self> {
        let game = config["game"].as_str().ok_or("Missing source game.")?;
        match game.parse::<GameId>() {
            Ok(GameId::Go) => go::ConfigGenerator::read(config, value)
                .map(Self::Go)
                .map_err(|e| format!("Invalid {game} gameConfigGenerator: {e}")),
            _ => Err(format!("No gameConfigGenerator registered for {game}.")),
        }
    }

    pub fn draw(&self, config: &mut Value, stream: impl Fn(&str, usize) -> Sampler) {
        match self {
            Self::Go(g) => g.draw(config, stream),
        }
    }

    pub fn matcher_for_recipe(&self, matcher: &GameConfigMatcher) -> Result<GameConfigMatcher> {
        match (self, matcher) {
            (Self::Go(g), GameConfigMatcher::Go(m)) => {
                Ok(GameConfigMatcher::Go(Box::new(g.matcher_for_recipe(m)?)))
            }
            _ => Err("The generator and model belong to different games.".into()),
        }
    }
}
