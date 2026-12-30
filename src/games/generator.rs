//! Each game has one generator and a corresponding concrete request type.
//! Resolving a request is independent of neural encoder support.
use crate::{
    ai::generation::Draw,
    game::{GameId, Sampler},
    generated::{Generate, Origin, Template},
    GameOperation, Result,
};
use serde_json::Value;

/// Keep the typed generator and its result paired through dispatch. A
/// resolved request can be shared by reversed seats before either game runs.
macro_rules! generators {
    ($($id:ident => $ty:ty),+ $(,)?) => {
        pub(crate) enum GameConfigGenerator {
            $($id(Box<$ty>)),+
        }

        #[derive(Clone)]
        pub(crate) enum GameConfig {
            Saved(Value),
            $($id(<$ty as Generate>::Config)),+
        }

        impl GameConfigGenerator {
            pub fn read(mut value: Value) -> Result<Self> {
                let game = value.as_object_mut()
                    .ok_or("Expected a gameConfigGenerator object.")?
                    .remove("game").ok_or("Missing generator game.")?;
                let name = game.as_str().ok_or("Expected a game ID.")?;
                let id = name.parse().map_err(|_| format!("Unknown game '{name}'."))?;
                match id {
                    $(GameId::$id => <$ty>::read(value).map(Box::new).map(Self::$id)),+
                }.map_err(|e| format!("Invalid {name} gameConfigGenerator: {e}"))
            }

            pub fn game(&self) -> &'static str {
                match self { $(Self::$id(_) => GameId::$id.into()),+ }
            }

            pub fn draw(&self, seeds: [u32; 2], stream: impl Fn(&str) -> Sampler)
                -> Result<(GameConfig, Option<Origin>)> {
                let mut draw = Draw::new(&stream);
                match self {
                    $(Self::$id(g) => {
                        let (config, origin) = g.draw(seeds, &mut draw)?;
                        Ok((GameConfig::$id(config), origin))
                    }),+
                }
            }
        }

        impl GameConfig {
            pub fn apply<T: GameOperation>(self, op: T) -> Result<T::Output> {
                match self {
                    Self::Saved(config) => crate::with_game(config, op),
                    $(Self::$id(config) => op.apply(<$ty>::build(config)?)),+
                }
            }
        }
    };
}

generators! {
    Amazons => Template<crate::amazons::generator::Rules>,
    Checkers => Template<crate::checkers::generator::Rules>,
    Chess => Template<crate::chess::generator::Rules>,
    Dots => Template<crate::dots::generator::Rules>,
    Go => crate::go::ConfigGenerator,
    Gomoku => Template<crate::gomoku::generator::Rules>,
    Hex => Template<crate::hex::generator::Rules>,
    Othello => crate::othello::ConfigGenerator,
    QuantumGo => Template<crate::quantum::generator::Rules>,
}

impl GameConfigGenerator {
    /// Check the entire declaration, including branches with a small weight.
    pub fn always_two_seats(&self) -> bool {
        match self {
            Self::Go(g) => g.always_two_seats(),
            Self::QuantumGo(g) => g.rules().iter().all(|r| r.always_two_seats()),
            Self::Amazons(_)
            | Self::Checkers(_)
            | Self::Chess(_)
            | Self::Dots(_)
            | Self::Gomoku(_)
            | Self::Hex(_)
            | Self::Othello(_) => true,
        }
    }
}
