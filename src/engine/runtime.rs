use crate::{game::*, moves::*, Id, Result};
use serde::Deserialize;
use serde_json::{json, Value};

#[derive(Deserialize)]
#[serde(tag = "op", rename_all = "camelCase")]
pub enum Request {
    Init { config: Value },
    Rollback { length: usize },
    Preview { actions: Vec<Id> },
    View,
    Actor,
    Inspect { actions: Vec<Id> },
    Decode { actions: Vec<Id> },
    RandomMove { seed: u32 },
    Validate { r#move: Move },
    Play { r#move: Move },
    Retained { target: Id },
    Outcomes,
    Resolve { outcome: String },
    Transition { r#move: Move },
    Notation { text: String },
    Timeout { actor: Id },
    Draw,
    Forced,
    Resign { actor: Id },
}
#[derive(Deserialize)]
pub struct Query {
    #[serde(default)]
    position: Id,
    #[serde(flatten)]
    request: Request,
}

pub trait Runtime {
    fn info(&self) -> &crate::Info;
    fn request(&mut self, position: Id, request: Request) -> Result<Value>;
}
struct Store<G: Game> {
    game: G,
    validated: Option<(Id, Choice)>,
    positions: Vec<Position<G::State>>,
}
pub fn store<G: Game + 'static>(game: G) -> Result<Box<dyn Runtime>> {
    Ok(Box::new(Store {
        positions: vec![game.initial()?],
        validated: None,
        game,
    }))
}
impl<G: Game> Runtime for Store<G> {
    fn info(&self) -> &crate::Info {
        self.game.info()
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
        let next = match request {
            Request::Init { .. } => return Err("Game already initialized.".into()),
            Request::Rollback { length } => {
                self.validated = None;
                let length = length.max(1);
                if length < self.positions.len() {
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
            Request::Resolve { outcome } => game.resolve(p, &outcome)?,
            Request::Transition { r#move } => return Ok(json!(game.transition(p, &r#move))),
            Request::Notation { text } => return Ok(json!(game.notation(p, &text)?)),
            Request::Timeout { actor } => game.timeout(p, seat(actor)?)?,
            Request::Draw => game.draw(p)?,
            Request::Forced => return Ok(json!(game.forced(p))),
            Request::Inspect { actions: ids } => {
                return Ok(game.inspect(p, &actions(&ids)?).view(game.info()))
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
                game.play(p, &choice)?
            }
            Request::Resign { actor } => game.resign(p, seat(actor)?)?,
        };
        let id = Id::from(self.positions.len());
        self.positions.push(next);
        Ok(json!(id))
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
            let game = crate::open(config)?;
            let info = game.info().view();
            self.game = Some(game);
            return Ok(info);
        }
        self.game
            .as_mut()
            .ok_or("Game is not initialized.")?
            .request(position, request)
    }
}
