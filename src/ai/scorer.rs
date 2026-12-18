use super::{
    model::Contract,
    task::Port,
    tensors::{Features, Input, Prediction, Topology},
    Evaluation, Evaluator,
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
    Seats,
    /// One scalar for the side to move in a two-seat zero-sum game.
    ActorZeroSum,
}

impl ValueHead {
    #[cfg(all(feature = "training", not(target_arch = "wasm32")))]
    pub fn target<'a>(&self, values: &'a [f32], actor: usize) -> &'a [f32] {
        match self {
            Self::Seats => values,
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
            Self::Seats => prediction.values.clone(),
            Self::ActorZeroSum => {
                let value = prediction.values[0];
                let first = if actor == 0 { value } else { -value };
                vec![first, -first]
            }
        };
        Ok(Evaluation {
            values,
            logits: prediction.masked(actions)?,
        })
    }
}

/// The game owns the meaning of feature channels and of each output head.
pub struct Codec<G: Game> {
    pub contract: Contract,
    pub key: String,
    encode: Box<Encode<G>>,
    pub head: ValueHead,
}

impl<G: Game> Codec<G> {
    pub fn new(
        contract: Contract,
        encode: impl Fn(&G, &State<G>, &[usize]) -> Result<Features> + 'static,
        head: ValueHead,
    ) -> Self {
        let key = contract.keys().remove(0);
        Self {
            contract,
            key,
            encode: Box::new(encode),
            head,
        }
    }

    pub fn features(&self, game: &G, position: &State<G>, prefix: &[usize]) -> Result<Features> {
        let features = (self.encode)(game, position, prefix)?;
        features.validate(game.info().board.len(), &self.contract.layout)?;
        Ok(features)
    }

    pub fn check(&self, model: &Contract) -> Result<()> {
        if !model.keys().contains(&self.key) {
            return Err(format!(
                "The model does not match this {} setup and encoder.",
                self.contract.game
            ));
        }
        Ok(())
    }
}

pub struct Scorer<G: Game> {
    pub policy: super::policy::Policy,
    pub backend: Backend<G>,
}

pub enum Backend<G: Game> {
    Builtin(Box<dyn Evaluator<G>>),
    Neural {
        codec: Rc<Codec<G>>,
        topology: Arc<Topology>,
        port: Port,
        player: usize,
    },
}

impl<G: Game> Scorer<G> {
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
        output.normalize(game.info().seats.len(), actions.len())?;
        Ok(output)
    }
}
