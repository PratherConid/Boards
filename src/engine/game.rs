pub use crate::sampling::Sampler;
use crate::{graph::Graph, moves::*, Id, Result};
use serde::Serialize;
use serde_json::{json, Value};

#[derive(Serialize, Default)]
pub struct Features {
    pub preview: bool,
    pub notation: bool,
    pub retained: bool,
    pub draw: bool,
}

pub struct Info {
    pub id: &'static str,
    pub title: String,
    pub version: usize,
    pub board: Graph,
    pub seats: Vec<String>,
    pub colors: Vec<String>,
    pub palette: Vec<(String, String)>,
    pub features: Features,
    pub extra: Value,
}
impl Info {
    pub fn new(id: &'static str, title: &'static str, board: Graph) -> Self {
        Self {
            id,
            title: title.into(),
            board,
            version: 1,
            seats: vec!["Black".into(), "White".into()],
            colors: vec!["#26302c".into(), "#fff8e4".into()],
            palette: vec![],
            features: Features::default(),
            extra: json!({}),
        }
    }
    pub fn action(&self, id: &str) -> Option<usize> {
        self.palette
            .iter()
            .position(|(key, _)| key == id)
            .map(|i| i + self.board.len())
    }
    pub fn finish(&self) -> usize {
        self.board.len() + self.palette.len()
    }
    pub fn view(&self) -> Value {
        let palette: Vec<_> = self
            .palette
            .iter()
            .map(|(id, label)| json!({"id":id,"label":label}))
            .collect();
        let mut value = json!({
            "id": self.id,
            "title": self.title,
            "version": self.version,
            "board": self.board,
            "seats": self.seats,
            "colors": self.colors,
            "palette": palette,
            "features": self.features,
        });
        value
            .as_object_mut()
            .unwrap()
            .extend(self.extra.as_object().unwrap().clone());
        value
    }
}

/// A replayable opening. Games expose validated settings and concrete starting
/// positions. Requests, generator seeds and presentation metadata stay separate.
#[derive(Serialize)]
pub struct Definition<Setup> {
    game: &'static str,
    #[serde(flatten)]
    setup: Setup,
}

#[derive(Clone, Serialize, Debug)]
pub struct Outcome {
    pub kind: &'static str,
    pub winners: Vec<Id>,
    pub reason: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub margin: Option<f64>,
}
impl Outcome {
    pub fn new(kind: &'static str, winners: Vec<usize>, reason: impl Into<String>) -> Self {
        Self {
            kind,
            winners: winners.into_iter().map(Id::from).collect(),
            reason: reason.into(),
            margin: None,
        }
    }
}
#[derive(Clone)]
pub struct Position<T> {
    pub state: T,
    pub actor: Id,
    pub ply: usize,
    pub result: Option<Outcome>,
}
impl<T> Position<T> {
    pub fn new(state: T, actor: usize, ply: usize) -> Self {
        Self {
            state,
            actor: actor.into(),
            ply,
            result: None,
        }
    }
}

pub fn board_view(pieces: Vec<Value>) -> Value {
    json!({"pieces":pieces})
}
pub fn pieces(cells: &[u64], kind: &str) -> Vec<Value> {
    cells
        .iter()
        .map(|&n| {
            if n == 0 {
                Value::Null
            } else {
                json!({"kind":kind,"color":n-1})
            }
        })
        .collect()
}

#[derive(Serialize)]
pub struct Chance {
    pub id: String,
    pub label: String,
    pub weight: usize,
}

/// Only an active position can have an automatic continuation. Games with
/// both kinds choose exactly one before the host sees the position.
pub enum Automatic {
    Forced(Choice),
    Chance(Vec<Chance>),
}

#[derive(Serialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum Status<'a> {
    Decision { actor: Id },
    Forced { actor: Id, choice: Choice },
    Chance { outcomes: Vec<Chance> },
    Terminal { result: &'a Outcome },
}

pub fn stones(cells: &[u64], labels: &[&str]) -> Vec<Value> {
    cells
        .iter()
        .map(|&n| {
            if n == 0 {
                Value::Null
            } else {
                json!({"kind":"stone","color":n-1,"label":labels[Id::new(n-1).index()]})
            }
        })
        .collect()
}
/// A game owns the fixed board and settings. Positions and their rule history are
/// branch-local. Only pass choices from inspect, decode, validate or random_move to play.
pub trait Game {
    type State: Clone;
    fn info(&self) -> &Info;
    fn initial(&self) -> Result<Position<Self::State>>;
    fn setup(&self) -> impl Serialize + '_;
    fn definition(&self) -> Definition<impl Serialize + '_> {
        Definition {
            game: self.info().id,
            setup: self.setup(),
        }
    }
    /// Start an isolated batch of hypothetical moves. Descendants can share
    /// batch-local data. Dropping them must leave recorded positions intact.
    fn simulation_root(&self, p: &Position<Self::State>) -> Position<Self::State> {
        p.clone()
    }
    /// Discard the suffix of game-local indexes when a replay rolls back.
    fn after_rollback(&self, _retained: &[Position<Self::State>]) {}
    fn view(&self, p: &Position<Self::State>) -> Value;
    /// These facts are available even when no host has requested a board view.
    fn displayed_ply(&self, p: &Position<Self::State>) -> usize {
        p.ply
    }
    fn resigned<'p>(&self, _p: &'p Position<Self::State>) -> &'p [Id] {
        &[]
    }
    fn automatic(&self, _p: &Position<Self::State>) -> Option<Automatic> {
        None
    }
    fn status<'p>(&self, p: &'p Position<Self::State>) -> Status<'p> {
        if let Some(result) = &p.result {
            return Status::Terminal { result };
        }
        let actor = p.actor;
        match self.automatic(p) {
            None => Status::Decision { actor },
            Some(Automatic::Forced(choice)) => Status::Forced { actor, choice },
            Some(Automatic::Chance(outcomes)) => Status::Chance { outcomes },
        }
    }
    fn draft(&self, p: &Position<Self::State>, prefix: &[usize]) -> Draft;
    /// Sample a complete move continuing this draft. Override for unequal branch weights.
    fn random_move(
        &self,
        p: &Position<Self::State>,
        prefix: &[usize],
        rng: &mut Sampler,
    ) -> Result<Choice> {
        rng.complete(self, p, prefix.to_vec())
    }
    fn play(&self, p: &Position<Self::State>, choice: &Choice) -> Result<Position<Self::State>>;
    fn fields(&self) -> &[&str] {
        &["at"]
    }
    fn actions(&self, _p: &Position<Self::State>, m: &Move) -> Result<Vec<usize>> {
        m.actions(self.info(), self.fields())
    }
    fn notation(&self, _p: &Position<Self::State>, _text: &str) -> Result<Move> {
        Err("Game notation is unavailable here.".into())
    }
    fn timeout(&self, p: &Position<Self::State>, actor: usize) -> Result<Position<Self::State>> {
        let mut next = self.resign(p, actor)?;
        if let Some(end) = &mut next.result {
            if end.kind == "resignation" {
                end.kind = "timeout";
                end.reason = "Time expired".into()
            }
        }
        Ok(next)
    }
    fn draw(&self, p: &Position<Self::State>) -> Result<Position<Self::State>> {
        if !self.info().features.draw || p.result.is_some() {
            return Err("A draw by agreement is unavailable.".into());
        }
        let mut next = p.clone();
        next.result = Some(Outcome::new("agreement", vec![], "Draw by agreement"));
        Ok(next)
    }
    fn preview(&self, _p: &Position<Self::State>, _actions: &[usize]) -> Option<Vec<Value>> {
        None
    }
    fn resolve(&self, _p: &Position<Self::State>, _outcome: &str) -> Result<Position<Self::State>> {
        Err("Unknown chance outcome.".into())
    }
    fn transition(&self, _p: &Position<Self::State>, _m: &Move) -> Option<String> {
        None
    }
    fn retained(&self, _before: &Position<Self::State>, _after: &Position<Self::State>) -> Vec<Id> {
        vec![]
    }
    fn resign(&self, p: &Position<Self::State>, actor: usize) -> Result<Position<Self::State>> {
        if actor > 1 {
            return Err("That seat cannot resign.".into());
        }
        let mut next = p.clone();
        next.result = Some(Outcome::new("resignation", vec![1 - actor], "Resignation"));
        Ok(next)
    }
    fn inspect(&self, p: &Position<Self::State>, prefix: &[usize]) -> Draft {
        if p.result.is_some() || prefix.iter().any(|&a| a >= self.info().finish()) {
            return Draft::default();
        }
        self.draft(p, prefix)
    }
    fn decode(&self, p: &Position<Self::State>, actions: &[usize]) -> Result<Choice> {
        let prefix = actions
            .strip_suffix(&[self.info().finish()])
            .ok_or("The action sequence must end with Finish.")?;
        self.inspect(p, prefix)
            .complete
            .ok_or_else(|| "That action sequence is incomplete or illegal.".into())
    }
    fn validate(&self, p: &Position<Self::State>, m: &Move) -> Result<Choice> {
        let actions = self.actions(p, m)?;
        self.inspect(p, &actions)
            .complete
            .filter(|c| c.r#move == *m)
            .ok_or_else(|| "That move is illegal.".into())
    }
}
