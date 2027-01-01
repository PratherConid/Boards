//! A request is portable across board draws. Only a particular registry can
//! turn it into a concrete player identity.
use super::record::Teacher;
use crate::{
    ai::{utility, Evaluate, Evaluation, MoveSampler, Puct, Registration, Registry, Utility},
    game::Position,
    Result,
};
use serde::{Deserialize, Serialize};

pub(super) const UNIFORM: &str = "uniform";

fn uniform<G: Evaluate>(
    game: &G,
    _: &Position<G::State>,
    _: &[usize],
    actions: &[usize],
) -> Evaluation {
    Evaluation::uniform(game.info().seats.len(), actions)
}

/// The runner adds one training baseline without changing the game's interactive
/// evaluators.
pub(super) fn registry<G: Evaluate>(game: &G) -> Result<Registry<G>> {
    let baseline = Registration::builtin(UNIFORM, "Uniform", |_| Box::new(uniform::<G>));
    Registry::with_extra(game, Some(baseline))
}

/// All decisions made by one MCTS player use these settings, on either side
/// of a match. The game objective and the shared visit budget live elsewhere.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, deny_unknown_fields)]
pub struct PlayerSearch<U = utility::Options> {
    pub puct: Puct,
    pub utility: U,
}

impl PlayerSearch {
    pub fn validate(&self, game: &str) -> Result<()> {
        self.puct.validate()?;
        utility::resolve_search(game, &self.utility)?;
        Ok(())
    }
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Selection {
    pub id: Option<String>,
    pub model: Option<String>,
    pub encoder: Option<String>,
    pub search: PlayerSearch,
}

impl Selection {
    pub fn named(id: &str, search: PlayerSearch) -> Self {
        Self {
            id: Some(id.into()),
            model: None,
            encoder: None,
            search,
        }
    }

    /// Bare names in a match can select a sampling algorithm. Models and
    /// ID=PATH always bind to an evaluator under MCTS.
    pub fn sampler<G: Evaluate>(
        &self,
        game: &G,
        training: bool,
    ) -> Result<Option<&'static MoveSampler<G>>> {
        if self.model.is_some() || self.encoder.is_some() {
            return Ok(None);
        }
        let sampler = game
            .samplers()
            .iter()
            .find(|s| Some(s.id) == self.id.as_deref());
        if training && sampler.is_some() {
            return Err("A sampling algorithm cannot produce search targets.".into());
        }
        if sampler.is_some() && self.search != PlayerSearch::default() {
            return Err("A move sampler cannot use MCTS settings.".into());
        }
        Ok(sampler)
    }

    pub fn resolve_mcts<'a, G: Evaluate>(
        &'a self,
        registry: &'a Registry<G>,
    ) -> Result<MctsPlayer<'a, G>> {
        if self.model.is_some() != self.encoder.is_some() {
            return Err("Incomplete model identity.".into());
        }
        Ok(MctsPlayer {
            entry: registry.resolve(self.id.as_deref(), self.encoder.as_deref())?,
            model: self.model.as_deref(),
            search: PlayerSearch {
                puct: self.search.puct,
                utility: G::Utility::read_search(&self.search.utility)?,
            },
        })
    }
}

/// Search and the trajectory use the same game-resolved player settings.
pub struct MctsPlayer<'a, G: Evaluate> {
    pub entry: &'a Registration<G>,
    model: Option<&'a str>,
    pub search: PlayerSearch<utility::SearchSettings<G>>,
}

impl<G: Evaluate> MctsPlayer<'_, G> {
    pub fn teacher(&self, model_utility: Option<utility::Options>) -> Teacher {
        Teacher::Mcts {
            evaluator: self.entry.info.id.into(),
            encoder: self.entry.info.encoder.clone(),
            model: self.model.map(str::to_owned),
            search: PlayerSearch {
                puct: self.search.puct,
                utility: utility::fields(&self.search.utility),
            },
            model_utility,
        }
    }
}

/// Today's paired schedule reverses the two players on alternate tasks.
/// All subsequent consumers use the recorded assignment.
pub fn assignment(index: usize, seats: usize, players: usize) -> Result<Vec<usize>> {
    match (seats, players) {
        (_, 1) => Ok(vec![0; seats]),
        (2, 2) => Ok(vec![index % 2, 1 - index % 2]),
        _ => Err("Paired matches require two seats. Self-play accepts any seat count.".into()),
    }
}
