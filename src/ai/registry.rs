//! The game supplies the evaluator list. Resolve names once, outside MCTS.
use super::{
    model::Contract,
    policy::Policy,
    scorer::{Backend, Codec, Scorer},
    task::Port,
    tensors::Topology,
    Evaluate, Evaluation, Evaluator,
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
pub enum Strategy<G: Game> {
    Search(Scorer<G>),
    Direct(Pick<G>),
}

/// One model bound to one game. Each search gets its own port and player.
pub type Binding<G> = Box<dyn Fn(&G, Port, usize) -> Strategy<G>>;

type Build<G> = dyn Fn(&G) -> Box<dyn Evaluator<G>>;
type Score<G, T> = fn(&G, &T, &State<G>, &[usize], &[usize]) -> Result<Evaluation>;

#[derive(Serialize, Clone)]
pub struct Descriptor {
    pub id: &'static str,
    pub label: &'static str,
    pub direct: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub encoder: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub key: Option<String>,
}

pub struct Registration<G: Game> {
    pub info: Descriptor,
    pub policy: Policy,
    factory: Factory<G>,
}

enum Factory<G: Game> {
    Builtin(Rc<Build<G>>),
    Direct(Pick<G>),
    Network(Rc<Codec<G>>),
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
                key: None,
            },
            policy: Policy::default(),
            factory: Factory::Builtin(Rc::new(build)),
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
                key: None,
            },
            policy: Policy::default(),
            factory: Factory::Direct(pick),
        }
    }

    pub fn neural(id: &'static str, label: &'static str, codec: Codec<G>) -> Self {
        Self {
            info: Descriptor {
                id,
                label,
                direct: false,
                encoder: Some(codec.contract.encoder.clone()),
                key: Some(codec.key.clone()),
            },
            policy: Policy::adaptive(),
            factory: Factory::Network(Rc::new(codec)),
        }
    }

    pub fn codec(&self) -> Option<&Codec<G>> {
        match &self.factory {
            Factory::Network(codec) => Some(codec),
            _ => None,
        }
    }

    pub fn prepare(&self, game: &G, model: Option<&Contract>) -> Result<Binding<G>> {
        let policy = self.policy;
        match (&self.factory, model) {
            (Factory::Network(codec), Some(model)) => {
                codec.check(model)?;
                let topology = Topology::new(&game.info().board, model.grid.as_ref())?;
                let codec = Rc::clone(codec);
                Ok(Box::new(move |_, port, player| {
                    Strategy::Search(Scorer {
                        policy,
                        backend: Backend::Neural {
                            codec: Rc::clone(&codec),
                            topology: topology.clone(),
                            port,
                            player,
                        },
                    })
                }))
            }
            (Factory::Network(_), None) => Err("Load a neural model before searching.".into()),
            (_, Some(_)) => Err("This evaluator does not accept a checkpoint.".into()),
            (Factory::Builtin(build), None) => {
                let build = Rc::clone(build);
                Ok(Box::new(move |game, _, _| {
                    Strategy::Search(Scorer {
                        policy,
                        backend: Backend::Builtin(build(game)),
                    })
                }))
            }
            (Factory::Direct(pick), None) => {
                let pick = *pick;
                Ok(Box::new(move |_, _, _| Strategy::Direct(pick)))
            }
        }
    }
}

pub struct Registry<G: Game>(Vec<Registration<G>>);

impl<G: Evaluate> Registry<G> {
    pub fn new(game: &G) -> Result<Self> {
        Self::with_extra(game, None)
    }

    pub(super) fn with_extra(game: &G, extra: Option<Registration<G>>) -> Result<Self> {
        let mut entries = game.evaluators();
        if entries.first().is_none_or(|e| e.info.encoder.is_some()) {
            return Err("The default evaluator must work without a checkpoint.".into());
        }
        entries.extend(extra);
        for (i, entry) in entries.iter().enumerate() {
            let id = entry.info.id;
            if matches!(id, "" | "default" | "list")
                || entry.info.encoder.as_deref() == Some("")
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
        self.0.iter().map(|entry| entry.info.clone()).collect()
    }

    pub fn get(&self, id: &str) -> Result<&Registration<G>> {
        self.0
            .iter()
            .find(|e| e.info.id == id)
            .ok_or_else(|| format!("Unknown evaluator '{id}' for this game."))
    }

    /// Resolve a request against this setup. Only model requests without an
    /// explicit ID may infer the registration from its encoder.
    #[cfg(all(feature = "training", not(target_arch = "wasm32")))]
    pub fn resolve(&self, id: Option<&str>, encoder: Option<&str>) -> Result<&Registration<G>> {
        let entry = match id {
            Some("default") => &self.0[0],
            Some(id) => self.get(id)?,
            None => {
                let encoder = encoder.ok_or("Missing evaluator ID.")?;
                let mut candidates = self
                    .0
                    .iter()
                    .filter(|r| r.info.encoder.as_deref() == Some(encoder));
                let entry = candidates.next().ok_or("No evaluator for this encoder.")?;
                if candidates.next().is_some() {
                    return Err("Several evaluators use this encoder. Choose ID=PATH.".into());
                }
                entry
            }
        };
        if entry.info.encoder.as_deref() != encoder {
            return Err(format!(
                "Checkpoint and evaluator '{}' disagree.",
                entry.info.id
            ));
        }
        Ok(entry)
    }

    pub fn default_id(&self) -> &'static str {
        self.0[0].info.id
    }

    #[cfg(all(feature = "training", not(target_arch = "wasm32")))]
    pub fn training_encoder(&self, selected: Option<&str>) -> Result<Option<&Codec<G>>> {
        match selected {
            Some(id) => self
                .0
                .iter()
                .filter_map(Registration::codec)
                .find(|codec| codec.contract.encoder == id)
                .map(Some)
                .ok_or_else(|| format!("Unknown training encoder '{id}'.")),
            None => Ok(self.0.iter().find_map(Registration::codec)),
        }
    }
}
