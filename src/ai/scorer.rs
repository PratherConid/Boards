use super::{
    encoder::BoundEncoder,
    model::OutputLayout,
    task::Port,
    tensors::{Input, Topology},
    Evaluate, Evaluation, Evaluator,
};
use crate::{
    game::{Game, Position},
    Result,
};
use std::{rc::Rc, sync::Arc};

pub(super) type Build<G> = dyn Fn(&G) -> Box<dyn Evaluator<G>>;

/// A player's prepared resources live across searches. A new search adds
/// only its prediction port or a fresh built-in evaluator.
pub(super) enum Binding<G: Evaluate> {
    Builtin {
        build: Rc<Build<G>>,
    },
    Neural {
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
        port: Option<Port>,
        builtin_utility: G::Utility,
    ) -> Result<Scorer<G>> {
        Ok(match self {
            Self::Builtin { build } => Scorer {
                utility: builtin_utility,
                backend: Backend::Builtin(build(game)),
            },
            Self::Neural {
                encoder,
                topology,
                utility,
            } => Scorer {
                utility: utility.clone(),
                backend: Backend::Neural {
                    encoder: Rc::clone(encoder),
                    topology: Arc::clone(topology),
                    port: port.ok_or("A neural evaluator needs a prediction port.")?,
                },
            },
        })
    }
}

pub struct Scorer<G: Evaluate> {
    pub utility: G::Utility,
    backend: Backend<G>,
}

enum Backend<G: Game> {
    Builtin(Box<dyn Evaluator<G>>),
    Neural {
        encoder: Rc<BoundEncoder<G>>,
        topology: Arc<Topology>,
        port: Port,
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
            } => {
                let input = Input {
                    topology: Arc::clone(topology),
                    features: encoder.features(game, position, prefix)?,
                };
                let raw = port.predict(input).await?;
                Evaluation {
                    logits: raw.masked(actions)?,
                    forecast: encoder.forecast(Arc::unwrap_or_clone(raw))?,
                }
            }
        };
        output.normalize(actions.len())?;
        Ok(output)
    }
}
