//! The game supplies the evaluator list. Resolve names once, outside MCTS.
use super::{
    model::{Inference, Model, ModelSpec},
    Evaluate, Evaluation, Evaluator, Input, Prediction,
};
use crate::{
    game::{Game, Position, Sampler},
    moves::Choice,
    Result,
};
use serde::Serialize;
use std::{cell::OnceCell, rc::Rc};

type State<G> = Position<<G as Game>::State>;
type Pick<G> = fn(&G, &State<G>, &[usize], &mut Sampler) -> Result<Choice>;

/// A direct player draws a complete move without creating a search tree.
pub enum Strategy<'a, G: Game> {
    Search(Box<dyn Evaluator<G> + 'a>),
    Direct(Pick<G>),
}

type Build<G> = dyn Fn(&G) -> Box<dyn Evaluator<G>>;
type Score<G, T> = fn(&G, &T, &State<G>, &[usize], &[usize]) -> Result<Evaluation>;
pub(crate) type Encode<G> = fn(&G, &State<G>, &[usize]) -> Result<Input>;
type Decode<G> = fn(&G, &State<G>, &[usize], &Prediction) -> Result<Evaluation>;

#[derive(Serialize, Clone, Copy)]
pub struct Descriptor {
    pub id: &'static str,
    pub label: &'static str,
    pub direct: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub encoder: Option<&'static str>,
}

pub struct Registration<G: Game> {
    pub info: Descriptor,
    factory: Factory<G>,
}

enum Factory<G: Game> {
    Builtin(Box<Build<G>>),
    Direct(Pick<G>),
    Network(Encode<G>, Decode<G>),
}

struct Prepared<G: Game, T> {
    data: Rc<T>,
    score: Score<G, T>,
}

impl<G: Game, T> Evaluator<G> for Prepared<G, T> {
    fn evaluate(
        &mut self,
        game: &G,
        position: &State<G>,
        prefix: &[usize],
        actions: &[usize],
    ) -> Result<Evaluation> {
        (self.score)(game, &self.data, position, prefix, actions)
    }
}

impl<G: Evaluate> Registration<G> {
    pub fn builtin(
        id: &'static str,
        label: &'static str,
        build: impl Fn(&G) -> Box<dyn Evaluator<G>> + 'static,
    ) -> Self {
        Self {
            info: Descriptor {
                id,
                label,
                direct: false,
                encoder: None,
            },
            factory: Factory::Builtin(Box::new(build)),
        }
    }

    /// Prepare immutable data on first use in this game's registry. Each seat
    /// and subsequent analysis request shares the data across all branches.
    pub fn prepared<T: 'static>(
        id: &'static str,
        label: &'static str,
        prepare: impl Fn(&G) -> T + 'static,
        score: Score<G, T>,
    ) -> Self {
        let shared = OnceCell::new();
        Self::builtin(id, label, move |game| {
            let data = Rc::clone(shared.get_or_init(|| Rc::new(prepare(game))));
            Box::new(Prepared { data, score })
        })
    }

    pub fn direct(id: &'static str, label: &'static str, pick: Pick<G>) -> Self {
        Self {
            info: Descriptor {
                id,
                label,
                direct: true,
                encoder: None,
            },
            factory: Factory::Direct(pick),
        }
    }

    pub fn neural(
        id: &'static str,
        label: &'static str,
        encoder: &'static str,
        encode: Encode<G>,
        decode: Decode<G>,
    ) -> Self {
        Self {
            info: Descriptor {
                id,
                label,
                direct: false,
                encoder: Some(encoder),
            },
            factory: Factory::Network(encode, decode),
        }
    }

    pub fn bind<'a>(&self, game: &G, backend: &'a mut Backend) -> Result<Strategy<'a, G>> {
        match (&self.factory, backend) {
            (Factory::Builtin(build), Backend::None) => Ok(Strategy::Search(build(game))),
            (Factory::Direct(pick), Backend::None) => Ok(Strategy::Direct(*pick)),
            (Factory::Builtin(_) | Factory::Direct(_), _) => {
                Err("This evaluator does not accept a checkpoint.".into())
            }
            (Factory::Network(..), Backend::None) => {
                Err("Load a neural model before searching.".into())
            }
            (Factory::Network(encode, decode), inference) => {
                Ok(Strategy::Search(Box::new(Network {
                    encode: *encode,
                    decode: *decode,
                    inference,
                })))
            }
        }
    }
}

pub struct Registry<G: Game>(Vec<Registration<G>>);

impl<G: Evaluate> Registry<G> {
    pub fn new(game: &G) -> Result<Self> {
        let entries = game.evaluators();
        if entries.first().is_none_or(|e| e.info.encoder.is_some()) {
            return Err("The default evaluator must work without a checkpoint.".into());
        }
        for (i, entry) in entries.iter().enumerate() {
            let id = entry.info.id;
            if matches!(id, "" | "default" | "list")
                || entry.info.encoder == Some("")
                || entry.info.label.trim().is_empty()
                || !id
                    .bytes()
                    .all(|c| c.is_ascii_alphanumeric() || matches!(c, b'-' | b'_'))
                || entries[..i].iter().any(|e| e.info.id == id)
            {
                return Err(format!("Invalid or duplicate evaluator '{id}'."));
            }
        }
        Ok(Self(entries))
    }

    pub fn descriptors(&self) -> Vec<Descriptor> {
        self.0.iter().map(|entry| entry.info).collect()
    }

    pub fn get(&self, id: &str) -> Result<&Registration<G>> {
        self.0
            .iter()
            .find(|e| e.info.id == id)
            .ok_or_else(|| format!("Unknown evaluator '{id}' for this game."))
    }

    pub fn default_id(&self) -> &'static str {
        self.0[0].info.id
    }

    #[cfg(all(feature = "training", not(target_arch = "wasm32")))]
    pub fn training_encoder(&self, selected: &str) -> Option<(&'static str, Encode<G>)> {
        // A heuristic teacher can generate examples for the first network.
        let selected = self.0.iter().filter(|entry| entry.info.id == selected);
        selected.chain(&self.0).find_map(|reg| match reg.factory {
            Factory::Network(encode, _) => Some((reg.info.encoder?, encode)),
            _ => None,
        })
    }
}

/// Workers own the inference cache. Rebinding a game never copies weights
/// into its positions or forces a worker to throw away cached predictions.
#[derive(Default)]
pub enum Backend {
    #[default]
    None,
    Local(Box<Inference>),
    #[cfg(all(feature = "training", not(target_arch = "wasm32")))]
    Shared(super::batch::Client),
}

impl Backend {
    pub fn local(model: Model) -> Self {
        Self::Local(Box::new(Inference::new(model, 131072)))
    }
}

impl Descriptor {
    pub fn model(self) -> Result<ModelSpec> {
        self.encoder
            .map(|encoder| ModelSpec { encoder })
            .ok_or_else(|| "This evaluator does not accept a checkpoint.".into())
    }
}

struct Network<'a, G: Game> {
    encode: Encode<G>,
    decode: Decode<G>,
    inference: &'a mut Backend,
}

impl<G: Game> Evaluator<G> for Network<'_, G> {
    fn adaptive_exploration(&self) -> bool {
        true
    }

    fn evaluate(
        &mut self,
        game: &G,
        position: &State<G>,
        prefix: &[usize],
        actions: &[usize],
    ) -> Result<Evaluation> {
        let input = (self.encode)(game, position, prefix)?;
        let prediction = match self.inference {
            Backend::Local(inference) => inference.batch(vec![input]).pop().unwrap(),
            #[cfg(all(feature = "training", not(target_arch = "wasm32")))]
            Backend::Shared(client) => client.predict(input)?,
            Backend::None => unreachable!("validated at binding"),
        };
        (self.decode)(game, position, actions, &prediction)
    }
}
