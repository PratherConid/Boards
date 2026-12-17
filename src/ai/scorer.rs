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
use std::{cell::OnceCell, rc::Rc, sync::Arc};

type State<G> = Position<<G as Game>::State>;
type Encode<G> = dyn Fn(&G, &State<G>, &[usize]) -> Result<Features>;
type Decode<G> = fn(&G, &State<G>, &[usize], &Prediction) -> Result<Evaluation>;

/// The game owns the meaning of feature channels and of each output head.
pub struct Codec<G: Game> {
    pub contract: Contract,
    pub key: String,
    encode: Box<Encode<G>>,
    decode: Decode<G>,
    topology: OnceCell<Arc<Topology>>,
}

impl<G: Game> Codec<G> {
    pub fn new(
        contract: Contract,
        encode: impl Fn(&G, &State<G>, &[usize]) -> Result<Features> + 'static,
        decode: Decode<G>,
    ) -> Self {
        let key = contract.keys().remove(0);
        Self {
            contract,
            key,
            encode: Box::new(encode),
            decode,
            topology: OnceCell::new(),
        }
    }

    pub fn input(&self, game: &G, position: &State<G>, prefix: &[usize]) -> Result<Input> {
        let graph = self
            .topology
            .get_or_init(|| Topology::new(&game.info().board));
        Input::new(
            graph,
            (self.encode)(game, position, prefix)?,
            &self.contract.layout,
        )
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

pub enum Scorer<G: Game> {
    Builtin(Box<dyn Evaluator<G>>),
    Neural {
        codec: Rc<Codec<G>>,
        port: Port,
        player: usize,
    },
}

impl<G: Game> Scorer<G> {
    pub fn adaptive_exploration(&self) -> bool {
        matches!(self, Self::Neural { .. })
    }

    pub async fn predict(
        &mut self,
        game: &G,
        position: &State<G>,
        prefix: &[usize],
        actions: &[usize],
    ) -> Result<Evaluation> {
        let mut output = match self {
            Self::Builtin(eval) => eval.evaluate(game, position, prefix, actions)?,
            Self::Neural {
                codec,
                port,
                player,
            } => {
                let input = codec.input(game, position, prefix)?;
                let raw = port.predict(*player, input).await;
                raw.validate(&codec.contract.layout, game.info().board.len())?;
                (codec.decode)(game, position, actions, &raw)?
            }
        };
        output.normalize(game.info().seats.len(), actions.len())?;
        Ok(output)
    }
}
