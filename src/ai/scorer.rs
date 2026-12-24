use super::{
    model::{Contract, OutputLayout},
    policy::Policy,
    task::Port,
    tensors::{Features, Input, Prediction, Topology},
    Evaluate, Evaluation, Evaluator, Forecast, Payoff,
};
use crate::{
    game::{Game, Position},
    Result,
};
use std::{rc::Rc, sync::Arc};

type State<G> = Position<<G as Game>::State>;
type Encode<G> = dyn Fn(&G, &State<G>, &[usize]) -> Result<Features>;
/// Inverse mappings used for training targets and search utilities.
pub enum ValueHead {
    /// All game-specific outcomes in fixed order, independent of the actor.
    Absolute,
    /// One scalar for the side to move in a two-seat zero-sum game.
    ActorZeroSum,
}

impl ValueHead {
    #[cfg(all(feature = "training", not(target_arch = "wasm32")))]
    pub fn target<'a, T>(&self, values: &'a [T], actor: usize) -> &'a [T] {
        match self {
            Self::Absolute => values,
            Self::ActorZeroSum => &values[actor..=actor],
        }
    }

    fn decode(
        &self,
        actor: usize,
        actions: &[usize],
        prediction: &Prediction,
    ) -> Result<Evaluation> {
        let values = match self {
            Self::Absolute => prediction.values.clone(),
            Self::ActorZeroSum => {
                let value = prediction.values[0];
                let first = if actor == 0 { value } else { -value };
                vec![first, -first]
            }
        };
        let payoff = if prediction.utilities.is_empty() {
            Payoff::FromOutcomes
        } else {
            Payoff::Utilities(prediction.utilities.clone())
        };
        Ok(Evaluation {
            forecast: Forecast {
                outcomes: values,
                payoff,
            },
            logits: prediction.masked(actions)?,
        })
    }
}

/// The game owns the meaning of feature channels and of each output head.
pub struct Codec<G: Game> {
    pub contract: Contract,
    encode: Box<Encode<G>>,
    pub head: ValueHead,
}

impl<G: Game> Codec<G> {
    pub fn new(
        contract: Contract,
        encode: impl Fn(&G, &State<G>, &[usize]) -> Result<Features> + 'static,
        head: ValueHead,
    ) -> Self {
        Self {
            contract,
            encode: Box::new(encode),
            head,
        }
    }

    pub fn topology(&self, game: &G) -> Result<Arc<Topology>> {
        Topology::new(&game.info().board, self.contract.grid.as_ref())
    }

    pub fn features(&self, game: &G, position: &State<G>, prefix: &[usize]) -> Result<Features> {
        let features = (self.encode)(game, position, prefix)?;
        features.validate(game.info().board.len(), &self.contract.layout.inputs)?;
        Ok(features)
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
        codec: Rc<Codec<G>>,
        topology: Arc<Topology>,
        utility: G::Utility,
    },
}

impl<G: Evaluate> Binding<G> {
    pub fn output_layout(&self) -> Option<&OutputLayout> {
        match self {
            Self::Neural { codec, .. } => Some(&codec.contract.layout.outputs),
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
                codec,
                topology,
                utility,
            } => Scorer {
                utility: utility.clone(),
                policy: *policy,
                backend: Backend::Neural {
                    codec: Rc::clone(codec),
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
        codec: Rc<Codec<G>>,
        topology: Arc<Topology>,
        port: Port,
        player: usize,
    },
}

impl<G: Evaluate> Scorer<G> {
    pub async fn predict(
        &mut self,
        game: &G,
        position: &State<G>,
        prefix: &[usize],
        actions: &[usize],
    ) -> Result<Evaluation> {
        let mut output = match &mut self.backend {
            Backend::Builtin(eval) => eval.evaluate(game, position, prefix, actions)?,
            Backend::Neural {
                codec,
                topology,
                port,
                player,
            } => {
                let input = Input {
                    topology: Arc::clone(topology),
                    features: codec.features(game, position, prefix)?,
                };
                let raw = port.predict(*player, input).await;
                codec.head.decode(position.actor.index(), actions, &raw)?
            }
        };
        output.normalize(actions.len())?;
        Ok(output)
    }
}
