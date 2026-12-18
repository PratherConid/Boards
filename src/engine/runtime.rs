use crate::{
    ai::{Analysis, Evaluate, Prediction, Settings},
    game::*,
    moves::*,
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
        length: usize,
    },
    Preview {
        actions: Vec<Id>,
    },
    View,
    Actor,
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
    Play {
        r#move: Move,
    },
    Retained {
        target: Id,
    },
    Outcomes,
    Resolve {
        outcome: String,
    },
    Transition {
        r#move: Move,
    },
    Notation {
        text: String,
    },
    Timeout {
        actor: Id,
    },
    Draw,
    Forced,
    Resign {
        actor: Id,
    },
}
#[derive(Deserialize)]
pub struct Query {
    #[serde(default)]
    position: Id,
    #[serde(flatten)]
    request: Request,
}

pub trait Runtime {
    fn info(&self) -> Value;
    fn request(&mut self, position: Id, request: Request, sequence: Id) -> Result<Value>;
}
struct Store<G: Evaluate> {
    game: Rc<G>,
    validated: Option<(Id, Choice)>,
    positions: Rc<Vec<Position<G::State>>>,
    analysis: Analysis<G>,
}
struct Open;
impl crate::GameOperation for Open {
    type Output = Box<dyn Runtime>;
    fn apply<G: Evaluate + 'static>(self, game: G) -> Result<Self::Output> {
        Ok(Box::new(Store {
            positions: Rc::new(vec![game.initial()?]),
            validated: None,
            analysis: Analysis::new(&game)?,
            game: Rc::new(game),
        }))
    }
}
impl<G: Evaluate> Runtime for Store<G> {
    fn info(&self) -> Value {
        let mut info = self.game.info().view();
        info["samplers"] = json!(self
            .game
            .samplers()
            .iter()
            .map(|s| s.id)
            .collect::<Vec<_>>());
        info["evaluators"] = json!(self.analysis.registry.descriptors());
        info
    }
    fn request(&mut self, id: Id, request: Request, sequence: Id) -> Result<Value> {
        let game = &*self.game;
        match request {
            Request::Resume { ticket, prediction } => {
                let result = self.analysis.resume(ticket, prediction, sequence);
                if result.is_err() && !self.analysis.waiting() {
                    game.after_rollback(&self.positions);
                }
                return result;
            }
            Request::Cancel => {
                if self.analysis.waiting() {
                    self.analysis.cancel();
                    game.after_rollback(&self.positions);
                }
                return Ok(Value::Null);
            }
            _ if self.analysis.waiting() => {
                return Err("Resume or cancel the pending analysis first.".into())
            }
            _ => (),
        }
        let position = |id: Id| {
            id.checked(self.positions.len())
                .map(|i| &self.positions[i])
                .ok_or("Unknown game position.")
        };
        let p = position(id)?;
        let seat = |id: Id| id.checked(game.info().seats.len()).ok_or("Unknown seat.");
        let actions = |ids: &[Id]| {
            Id::checked_offsets(ids, game.info().finish() + 1).ok_or("Invalid action ID.")
        };
        let next_id = Id::from(self.positions.len());
        let next = match request {
            Request::Init { .. } | Request::Resume { .. } | Request::Cancel => unreachable!(),
            Request::Rollback { length } => {
                self.validated = None;
                let length = length.max(1);
                if length < self.positions.len() {
                    self.analysis.tree.clear();
                    Rc::make_mut(&mut self.positions).truncate(length);
                    game.after_rollback(&self.positions);
                }
                return Ok(Value::Null);
            }
            Request::Preview { actions: ids } => {
                return Ok(json!(game.preview(p, &actions(&ids)?)))
            }
            Request::Actor => return Ok(json!(game.actor(p))),
            Request::View => return Ok(game.view(p)),
            Request::Retained { target } => return Ok(json!(game.retained(p, position(target)?))),
            Request::Outcomes => return Ok(json!(game.outcomes(p))),
            Request::Resolve { outcome } => {
                let next = game.resolve(p, &outcome)?;
                self.analysis.tree.resolved(id, next_id, &outcome);
                next
            }
            Request::Transition { r#move } => return Ok(json!(game.transition(p, &r#move))),
            Request::Notation { text } => return Ok(json!(game.notation(p, &text)?)),
            Request::Timeout { actor } => game.timeout(p, seat(actor)?)?,
            Request::Draw => game.draw(p)?,
            Request::Forced => return Ok(json!(game.forced(p))),
            Request::Inspect { actions: ids } => {
                return Ok(game.inspect(p, &actions(&ids)?).view(game.info()))
            }
            Request::Evaluator { id, checkpoint } => {
                self.analysis.select(game, &id, checkpoint)?;
                return Ok(Value::Null);
            }
            Request::Analyze { settings } => {
                let result = self.analysis.start(
                    Rc::clone(&self.game),
                    Rc::clone(&self.positions),
                    id,
                    settings,
                    sequence,
                );
                if result.is_err() {
                    game.after_rollback(&self.positions);
                }
                return result;
            }
            Request::Sample {
                algorithm,
                seed,
                actions: ids,
            } => {
                if game.actor(p).is_none()
                    || game.forced(p).is_some()
                    || !game.outcomes(p).is_empty()
                {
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
                return Ok(json!((sampler.pick)(
                    game,
                    p,
                    &prefix,
                    &mut Sampler(seed.into())
                )?));
            }
            Request::RandomMove { seed } => {
                if game.actor(p).is_none() || game.forced(p).is_some() {
                    return Ok(Value::Null);
                }
                let choice = game.random_move(p, &[], &mut Sampler(seed.into()))?;
                let value = json!(choice.r#move);
                self.validated = Some((id, choice));
                return Ok(value);
            }
            Request::Decode { actions: ids } => {
                let choice = game.decode(p, &actions(&ids)?)?;
                let value = json!(choice);
                self.validated = Some((id, choice));
                return Ok(value);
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
                return Ok(value);
            }
            Request::Play { r#move } => {
                // Reuse only a choice checked against this exact immutable parent.
                let choice = match self.validated.take() {
                    Some((parent, choice)) if parent == id && choice.r#move == r#move => choice,
                    _ => game.validate(p, &r#move)?,
                };
                let next = game.play(p, &choice)?;
                self.analysis
                    .tree
                    .played(id, next_id, &choice, game.info().finish());
                next
            }
            Request::Resign { actor } => game.resign(p, seat(actor)?)?,
        };
        Rc::make_mut(&mut self.positions).push(next);
        Ok(json!(next_id))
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
