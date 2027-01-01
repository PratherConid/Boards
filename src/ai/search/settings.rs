use crate::{
    ai::{utility, Evaluate, Puct, Utility},
    Result,
};
use serde::{Deserialize, Serialize};

/// The choices that stay with one MCTS player when seats are exchanged.
/// The evaluator owns the game objective. The host supplies a visit budget.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, deny_unknown_fields)]
#[cfg_attr(feature = "view-types", derive(ts_rs::TS))]
pub struct PlayerSearch<U> {
    pub puct: Puct,
    pub utility: U,
}

pub type PlayerOptions = PlayerSearch<utility::Options>;

impl PlayerOptions {
    pub fn resolve<G: Evaluate>(&self) -> Result<PlayerSearch<utility::SearchSettings<G>>> {
        self.puct.validate()?;
        Ok(PlayerSearch {
            puct: self.puct,
            utility: G::Utility::read_search(&self.utility)?,
        })
    }
}

#[cfg(all(feature = "training", not(target_arch = "wasm32")))]
impl<U: Serialize> PlayerSearch<U> {
    /// Persist the exact settings used by the player, including game defaults.
    pub fn options(&self) -> PlayerOptions {
        PlayerSearch {
            puct: self.puct,
            utility: utility::fields(&self.utility),
        }
    }
}

#[cfg(all(feature = "training", not(target_arch = "wasm32")))]
impl crate::GameKindOperation for &PlayerOptions {
    type Output = PlayerOptions;

    fn apply<G: Evaluate>(self, _: fn(serde_json::Value) -> Result<G>) -> Result<Self::Output> {
        Ok(self.resolve::<G>()?.options())
    }
}
