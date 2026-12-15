use crate::{
    ai::{Budget, Evaluate, Evaluator, Search},
    game::*,
    moves::*,
    Id, Result,
};
use serde::Deserialize;
use serde_json::{json, Value};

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
    Model {
        checkpoint: Value,
    },
    Analyze {
        visits: u32,
        #[serde(rename = "timeMs")]
        time_ms: Option<u64>,
        seed: u32,
        #[serde(default)]
        actions: Vec<Id>,
        #[serde(default)]
        reset: bool,
        #[serde(default)]
        ownership: bool,
    },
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
    fn request(&mut self, position: Id, request: Request) -> Result<Value>;
}
struct Store<G: Game> {
    game: G,
    validated: Option<(Id, Choice)>,
    positions: Vec<Position<G::State>>,
    search: Search,
    evaluator: Evaluator,
}
struct Open;
impl crate::GameOperation for Open {
    type Output = Box<dyn Runtime>;
    fn apply<G: Evaluate + 'static>(self, game: G) -> Result<Self::Output> {
        Ok(Box::new(Store {
            positions: vec![game.initial()?],
            validated: None,
            search: Search::default(),
            evaluator: Evaluator::default(),
            game,
        }))
    }
}
impl<G: Evaluate> Runtime for Store<G> {
    fn info(&self) -> Value {
        let mut info = self.game.info().view();
        if let Some(model) = G::MODEL {
            info["modelEncoder"] = json!(model.encoder);
        }
        info
    }
    fn request(&mut self, id: Id, request: Request) -> Result<Value> {
        let game = &self.game;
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
            Request::Init { .. } => return Err("Game already initialized.".into()),
            Request::Rollback { length } => {
                self.validated = None;
                let length = length.max(1);
                if length < self.positions.len() {
                    self.search.clear();
                    self.positions.truncate(length);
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
                self.search.resolved(id, next_id, &outcome);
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
            Request::Model { checkpoint } => {
                self.evaluator = if checkpoint.is_null() {
                    Evaluator::Heuristic
                } else {
                    let spec = G::MODEL.ok_or("No neural evaluator for this game.")?;
                    Evaluator::local(spec.load(checkpoint)?)
                };
                self.search.clear();
                return Ok(Value::Null);
            }
            Request::Analyze {
                visits,
                time_ms,
                seed,
                actions: prefix,
                reset,
                ownership,
            } => {
                if reset {
                    self.search.clear();
                }
                let budget = Budget::new(visits, time_ms);
                let prefix = actions(&prefix)?;
                self.search
                    .start(game, id, p, &prefix, &mut self.evaluator)?;
                self.search.observe_ownership(ownership);
                let reused = self.search.visits();
                let result = self.search.run(
                    game,
                    p,
                    budget,
                    &mut Sampler(seed.into()),
                    &mut self.evaluator,
                    &self.positions,
                );
                if let Err(error) = result {
                    self.search.clear();
                    return Err(error);
                }
                return Ok(json!(self.search.report(game, p, reused)?));
            }
            Request::RandomMove { seed } => {
                if game.actor(p).is_none() || game.forced(p).is_some() {
                    return Ok(Value::Null);
                }
                let choice = game.random_move(p, &mut Sampler(seed.into()))?;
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
                self.search
                    .played(id, next_id, &choice, game.info().finish());
                next
            }
            Request::Resign { actor } => game.resign(p, seat(actor)?)?,
        };
        self.positions.push(next);
        Ok(json!(next_id))
    }
}

#[derive(Default)]
pub struct Session {
    game: Option<Box<dyn Runtime>>,
}
impl Session {
    pub fn execute(&mut self, input: &str) -> Result<Value> {
        let Query { position, request } =
            serde_json::from_str(input).map_err(|e| format!("Invalid move or request. {e}"))?;
        if let Request::Init { config } = request {
            let game = crate::with_game(config, Open)?;
            let info = game.info();
            self.game = Some(game);
            return Ok(info);
        }
        self.game
            .as_mut()
            .ok_or("Game is not initialized.")?
            .request(position, request)
    }
}
