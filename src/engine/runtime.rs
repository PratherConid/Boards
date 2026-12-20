use crate::{
    ai::{Analysis, Descriptor, Evaluate, Prediction, Settings},
    event::RuleEvent,
    game::*,
    moves::*,
    status::StoredPosition,
    Id, Result,
};
use serde::Deserialize;
use serde_json::{json, Value};
use std::rc::Rc;

#[derive(Deserialize)]
#[serde(tag = "op", rename_all = "camelCase")]
pub enum Request {
    Init {
        config: Value,
    },
    Rollback {
        checkpoint: Id,
    },
    Apply {
        event: RuleEvent,
    },
    Preview {
        actions: Vec<Id>,
    },
    View,
    Inspect {
        actions: Vec<Id>,
    },
    Decode {
        actions: Vec<Id>,
    },
    RandomMove {
        seed: u32,
    },
    Sample {
        algorithm: String,
        seed: u32,
        actions: Vec<Id>,
    },
    Evaluator {
        id: String,
        checkpoint: Option<Value>,
    },
    MatchModels {
        id: String,
        targets: Vec<crate::ai::ModelTarget>,
    },
    Analyze {
        #[serde(flatten)]
        settings: Settings,
    },
    Resume {
        ticket: Id,
        prediction: Prediction,
    },
    Cancel,
    Validate {
        r#move: Move,
    },
    Retained {
        target: Id,
    },
    Notation {
        text: String,
    },
}
#[derive(Deserialize)]
pub struct Query {
    position: Option<Id>,
    #[serde(flatten)]
    request: Request,
}

pub trait Runtime {
    fn info(&self) -> Value;
    fn request(&mut self, position: Option<Id>, request: Request, sequence: Id) -> Result<Value>;
}

#[derive(serde::Serialize)]
#[cfg_attr(feature = "view-types", derive(ts_rs::TS))]
pub struct Initialization<'a, Resolved> {
    #[serde(flatten)]
    info: &'a Info,
    root: StoredPosition<'a>,
    resolved: Resolved,
    metadata: GameMetadata<'a>,
    samplers: Vec<&'static str>,
    evaluators: Vec<Descriptor>,
}

struct Store<G: Evaluate> {
    game: Rc<G>,
    validated: Option<(Id, Choice)>,
    positions: Vec<Position<G::State>>,
    analysis: Analysis<G>,
}
impl<G: Evaluate> Store<G> {
    fn point(&self, handle: Id) -> StoredPosition<'_> {
        let p = &self.positions[handle.index()];
        StoredPosition {
            handle,
            checkpoint: Id::from(self.positions.len()),
            status: self.game.status(p),
            ply: self.game.displayed_ply(p),
            resigned: self.game.resigned(p),
        }
    }
}

struct Open;
impl crate::GameOperation for Open {
    type Output = Box<dyn Runtime>;
    fn apply<G: Evaluate + 'static>(self, game: G) -> Result<Self::Output> {
        Ok(Box::new(Store {
            positions: vec![game.initial()?],
            validated: None,
            analysis: Analysis::new(&game)?,
            game: Rc::new(game),
        }))
    }
}
impl<G: Evaluate> Runtime for Store<G> {
    fn info(&self) -> Value {
        json!(Initialization {
            info: self.game.info(),
            root: self.point(0.into()),
            resolved: self.game.definition(),
            metadata: self.game.metadata(),
            samplers: self.game.samplers().iter().map(|s| s.id).collect(),
            evaluators: self.analysis.registry.descriptors(),
        })
    }
    fn request(&mut self, id: Option<Id>, request: Request, sequence: Id) -> Result<Value> {
        let game = &*self.game;
        match request {
            Request::MatchModels { id, targets } => {
                let encoder = self
                    .analysis
                    .registry
                    .get(&id)?
                    .encoder()
                    .ok_or("This evaluator takes no network.")?;
                return Ok(json!(targets
                    .into_iter()
                    .map(|t| encoder.matches(t))
                    .collect::<Vec<_>>()));
            }
            Request::Resume { ticket, prediction } => {
                return self.analysis.resume(ticket, prediction, sequence);
            }
            Request::Cancel => {
                self.analysis.cancel();
                return Ok(Value::Null);
            }
            _ if self.analysis.waiting() => {
                return Err("Resume or cancel the pending analysis first.".into())
            }
            Request::Rollback { checkpoint } => {
                let length = checkpoint
                    .checked(self.positions.len() + 1)
                    .filter(|&n| n > 0)
                    .ok_or("Invalid rollback point.")?;
                self.validated = None;
                if length < self.positions.len() {
                    self.analysis.tree.clear();
                    self.positions.truncate(length);
                    game.after_rollback(&self.positions);
                }
                return Ok(Value::Null);
            }
            Request::Evaluator { id, checkpoint } => {
                self.analysis.select(game, &id, checkpoint)?;
                return Ok(Value::Null);
            }
            _ => (),
        }
        let id = id.ok_or("Missing position handle.")?;
        let position = |id: Id| {
            id.checked(self.positions.len())
                .map(|i| &self.positions[i])
                .ok_or("Unknown game position.")
        };
        let p = position(id)?;
        let actions = |ids: &[Id]| {
            Id::checked_offsets(ids, game.info().finish() + 1).ok_or("Invalid action ID.")
        };
        match request {
            Request::Init { .. }
            | Request::MatchModels { .. }
            | Request::Resume { .. }
            | Request::Cancel
            | Request::Rollback { .. }
            | Request::Evaluator { .. } => unreachable!(),
            Request::Preview { actions: ids } => Ok(json!(game.preview(p, &actions(&ids)?))),
            Request::View => Ok(json!(game.view(p))),
            Request::Retained { target } => Ok(json!(game.retained(p, position(target)?))),
            Request::Notation { text } => Ok(json!(game.notation(p, &text)?)),
            Request::Inspect { actions: ids } => Ok(json!(game
                .inspect(p, &actions(&ids)?)
                .into_view(game.info()))),
            Request::Analyze { settings } => {
                self.analysis
                    .start(Rc::clone(&self.game), p.clone(), id, settings, sequence)
            }
            Request::Sample {
                algorithm,
                seed,
                actions: ids,
            } => {
                if !matches!(game.status(p), Status::Decision { .. }) {
                    return Err("Choose a playable position for the engine.".into());
                }
                let sampler = game
                    .samplers()
                    .iter()
                    .find(|s| s.id == algorithm)
                    .ok_or("This algorithm is unavailable for this game.")?;
                let prefix =
                    Id::checked_offsets(&ids, game.info().finish()).ok_or("Invalid action ID.")?;
                if prefix.is_empty() {
                    if let Some(choice) = game.recovery_move(p) {
                        return Ok(json!(choice));
                    }
                }
                Ok(json!((sampler.pick)(
                    game,
                    p,
                    &prefix,
                    &mut Sampler(seed.into())
                )?))
            }
            Request::RandomMove { seed } => {
                if !matches!(game.status(p), Status::Decision { .. }) {
                    return Ok(Value::Null);
                }
                let choice = game.random_move(p, &[], &mut Sampler(seed.into()))?;
                let value = json!(choice.r#move);
                self.validated = Some((id, choice));
                Ok(value)
            }
            Request::Decode { actions: ids } => {
                let choice = game.decode(p, &actions(&ids)?)?;
                let value = json!(choice);
                self.validated = Some((id, choice));
                Ok(value)
            }
            Request::Validate { r#move } => {
                if let Some((parent, choice)) = &self.validated {
                    if *parent == id && choice.r#move == r#move {
                        return Ok(json!(choice));
                    }
                }
                let choice = game.validate(p, &r#move)?;
                let value = json!(choice);
                self.validated = Some((id, choice));
                Ok(value)
            }
            Request::Apply { event } => {
                let checked = self
                    .validated
                    .take()
                    .and_then(|(parent, choice)| (parent == id).then_some(choice));
                let applied = event.apply(game, p, checked)?;
                let next = Id::from(self.positions.len());
                if let Some(choice) = applied.choice {
                    self.analysis
                        .tree
                        .played(id, next, &choice, game.info().finish());
                } else if let RuleEvent::Chance { outcome } = &event {
                    self.analysis.tree.resolved(id, next, outcome);
                }
                self.positions.push(applied.position);
                Ok(json!({"position":self.point(next), "label":applied.label, "event":event}))
            }
        }
    }
}

#[derive(Default)]
pub struct Session {
    sequence: u64,
    game: Option<Box<dyn Runtime>>,
}
impl Session {
    pub fn execute(&mut self, input: &str) -> Result<Value> {
        let Query { position, request } =
            serde_json::from_str(input).map_err(|e| format!("Invalid move or request. {e}"))?;
        self.sequence = self
            .sequence
            .checked_add(1)
            .ok_or("Session request limit reached.")?;
        if let Request::Init { config } = request {
            let game = crate::with_game(config, Open)?;
            let info = game.info();
            self.game = Some(game);
            return Ok(info);
        }
        self.game
            .as_mut()
            .ok_or("Game is not initialized.")?
            .request(position, request, Id::new(self.sequence))
    }
}
