//! A request is portable across board draws. Only a particular registry can
//! turn it into a concrete player identity.
use super::{record::Teacher, Options, Player, Service};
use crate::{
    ai::{policy::Policy, Evaluate, Evaluation, MoveSampler, Registration, Registry},
    game::Position,
    GameOperation, Result,
};
use serde::{Deserialize, Serialize};

pub(super) const UNIFORM: &str = "uniform";

fn uniform<G: Evaluate>(
    game: &G,
    _: &Position<G::State>,
    _: &[usize],
    actions: &[usize],
) -> Evaluation {
    Evaluation::uniform(vec![0.; game.info().seats.len()], actions)
}

/// The runner adds one training baseline without changing the game's interactive
/// evaluators. Keep the same search policy when a network takes over.
pub(super) fn registry<G: Evaluate>(game: &G) -> Result<Registry<G>> {
    let mut baseline = Registration::builtin(UNIFORM, "Uniform", |_| Box::new(uniform::<G>));
    baseline.policy = Policy::adaptive();
    Registry::with_extra(game, Some(baseline))
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Selection {
    pub id: Option<String>,
    pub model: Option<String>,
    pub encoder: Option<String>,
}

impl Selection {
    pub fn named(id: &str) -> Self {
        Self {
            id: Some(id.into()),
            model: None,
            encoder: None,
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
        Ok(sampler)
    }

    pub fn resolve_mcts<'a, G: Evaluate>(
        &self,
        registry: &'a Registry<G>,
    ) -> Result<(&'a Registration<G>, Teacher)> {
        if self.model.is_some() != self.encoder.is_some() {
            return Err("Incomplete model identity.".into());
        }
        let entry = registry.resolve(self.id.as_deref(), self.encoder.as_deref())?;
        let teacher = Teacher::Mcts {
            evaluator: entry.info.id.into(),
            policy: entry.policy,
            encoder: entry.info.encoder.clone(),
            model: self.model.clone(),
        };
        Ok((entry, teacher))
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

struct Check<'a> {
    player: &'a Player,
    teacher: bool,
}

impl GameOperation for Check<'_> {
    type Output = ();
    fn apply<G: Evaluate>(self, game: G) -> Result<()> {
        if !self.teacher && game.info().seats.len() != 2 {
            return Err(
                "Paired matches need two seats. Set evaluation to null for training only.".into(),
            );
        }
        if self
            .player
            .selection
            .sampler(&game, self.teacher)?
            .is_some()
        {
            return Ok(());
        }
        let registry = registry(&game)?;
        let (entry, _) = self.player.selection.resolve_mcts(&registry)?;
        if let Some(model) = &self.player.model {
            entry
                .encoder()
                .ok_or("Expected a neural evaluator.")?
                .bind(&game, &model.contract)?;
        }
        Ok(())
    }
}

/// Preflight a training participant. Preserve aliases in the request so
/// collection can check the actual binding again on each scheduled draw.
pub(super) fn check(o: &Options, teacher: bool) -> Result<()> {
    let service = Service::new(&o.model, o)?;
    for (source, input) in o.pool.items.iter().enumerate() {
        let setup = input.resolve(source, [0; 2], o.branch)?;
        crate::with_game(
            setup.config,
            Check {
                player: &service.player,
                teacher,
            },
        )?;
    }
    let mut binding = serde_json::json!(service.player.selection);
    if let Some(grid) = service
        .player
        .model
        .as_ref()
        .and_then(|m| m.contract.grid.as_ref())
    {
        binding["grid"] = serde_json::json!(grid);
    }
    println!("{binding}");
    Ok(())
}
