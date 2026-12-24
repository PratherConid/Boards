use super::{
    encoder::BoundEncoder,
    model::OutputLayout,
    policy::Policy,
    task::Port,
    tensors::{Input, Prediction, Topology},
    Evaluate, Evaluation, Evaluator, Forecast, Payoff,
};
use crate::{
    game::{Game, Position},
    Result,
};
use std::{rc::Rc, sync::Arc};

impl Prediction {
    fn decode(&self, actions: &[usize]) -> Result<Evaluation> {
        let payoff = if self.utilities.is_empty() {
            Payoff::FromPairs
        } else {
            Payoff::Utilities(self.utilities.clone())
        };
        Ok(Evaluation {
            forecast: Forecast {
                pairwise_ahead: self.pairwise_ahead.clone(),
                payoff,
            },
            logits: self.masked(actions)?,
        })
    }
}

pub(super) type Build<G> = dyn Fn(&G) -> Box<dyn Evaluator<G>>;

/// A player's prepared resources live across searches. A new search adds
/// only its prediction port and player index, or a fresh built-in evaluator.
pub(super) enum Binding<G: Evaluate> {
    Builtin {
        policy: Policy,
        build: Rc<Build<G>>,
    },
    Neural {
        policy: Policy,
        encoder: Rc<BoundEncoder<G>>,
        topology: Arc<Topology>,
        utility: G::Utility,
    },
}

impl<G: Evaluate> Binding<G> {
    pub fn output_layout(&self) -> Option<&OutputLayout> {
        match self {
            Self::Neural { encoder, .. } => Some(&encoder.contract.layout.outputs),
            Self::Builtin { .. } => None,
        }
    }

    /// Only a built-in evaluator can take its objective from the caller.
    /// In particular a neural leaf and its terminal descendants must agree.
    pub fn scorer(
        &self,
        game: &G,
        port: Port,
        player: usize,
        builtin_utility: G::Utility,
    ) -> Scorer<G> {
        match self {
            Self::Builtin { policy, build } => Scorer {
                utility: builtin_utility,
                policy: *policy,
                backend: Backend::Builtin(build(game)),
            },
            Self::Neural {
                policy,
                encoder,
                topology,
                utility,
            } => Scorer {
                utility: utility.clone(),
                policy: *policy,
                backend: Backend::Neural {
                    encoder: Rc::clone(encoder),
                    topology: Arc::clone(topology),
                    port,
                    player,
                },
            },
        }
    }
}

pub struct Scorer<G: Evaluate> {
    pub utility: G::Utility,
    pub policy: Policy,
    backend: Backend<G>,
}

enum Backend<G: Game> {
    Builtin(Box<dyn Evaluator<G>>),
    Neural {
        encoder: Rc<BoundEncoder<G>>,
        topology: Arc<Topology>,
        port: Port,
        player: usize,
    },
}

impl<G: Evaluate> Scorer<G> {
    pub async fn predict(
        &mut self,
        game: &G,
        position: &Position<G::State>,
        prefix: &[usize],
        actions: &[usize],
    ) -> Result<Evaluation> {
        let mut output = match &mut self.backend {
            Backend::Builtin(eval) => eval.evaluate(game, position, prefix, actions)?,
            Backend::Neural {
                encoder,
                topology,
                port,
                player,
            } => {
                let input = Input {
                    topology: Arc::clone(topology),
                    features: encoder.features(game, position, prefix)?,
                };
                let raw = port.predict(*player, input).await;
                raw.decode(actions)?
            }
        };
        output.normalize(actions.len())?;
        Ok(output)
    }
}
