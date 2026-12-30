pub use crate::{
    game_views::{GameId, GameMetadata, GameView},
    info::{Features, Info, Setting, VertexMarker},
    sampling::Sampler,
    status::{Automatic, Chance, Outcome, Status, Termination},
    view::{pieces, stones, BoardView, PieceView, PieceViews},
};
use crate::{moves::*, Id, Result};
use serde::Serialize;

/// Apply a field's default only on omission. If present, even a JSON null
/// must deserialize as the declared type.
pub(crate) fn present<'de, T: serde::Deserialize<'de>, D: serde::Deserializer<'de>>(
    d: D,
) -> std::result::Result<Option<T>, D::Error> {
    T::deserialize(d).map(Some)
}

/// A replayable opening. Games expose validated settings and concrete starting
/// positions. Requests, generator seeds and presentation metadata stay separate.
#[derive(Serialize)]
pub struct Definition<Setup> {
    game: GameId,
    #[serde(flatten)]
    setup: Setup,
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

/// A game owns the fixed board and settings. Positions and their rule history are
/// branch-local. Only pass choices from inspect, decode, validate or random_move to play.
pub trait Game {
    type State: Clone;
    fn info(&self) -> &Info;
    fn initial(&self) -> Result<Position<Self::State>>;
    fn setup(&self) -> impl Serialize + '_;
    fn metadata(&self) -> GameMetadata<'_> {
        GameMetadata::None
    }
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
    fn view<'a>(&'a self, p: &'a Position<Self::State>) -> BoardView<'a>;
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
            if end.kind == Termination::Resignation {
                end.kind = Termination::Timeout;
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
        next.result = Some(Outcome::new(
            Termination::Agreement,
            vec![],
            "Draw by agreement",
        ));
        Ok(next)
    }
    fn preview<'a>(
        &'a self,
        _p: &'a Position<Self::State>,
        _actions: &[usize],
    ) -> Option<PieceViews<'a>> {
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
        next.result = Some(Outcome::new(
            Termination::Resignation,
            vec![1 - actor],
            "Resignation",
        ));
        Ok(next)
    }
    fn inspect(&self, p: &Position<Self::State>, prefix: &[usize]) -> Draft {
        if p.result.is_some() || prefix.iter().any(|&a| a >= self.info().finish()) {
            return Draft::default();
        }
        self.draft(p, prefix)
    }
    /// Advance the input, including every forced selection, without changing
    /// the position. Only the caller of play commits a completed move.
    fn next_action(&self, p: &Position<Self::State>, mut path: Vec<usize>) -> Result<MoveInput> {
        let finish = self.info().finish();
        if path.last() == Some(&finish) {
            return self.decode(p, &path).map(MoveInput::Complete);
        }
        loop {
            let (legal, complete) = self.inspect(p, &path).into_actions(self.info());
            match legal.as_slice() {
                [] => return Err("No legal continuation of this draft.".into()),
                [id] if *id == finish => return Ok(MoveInput::Complete(complete.unwrap())),
                [id] => path.push(*id),
                _ => {
                    return Ok(MoveInput::Select(ActionPoint {
                        prefix: path,
                        legal,
                    }))
                }
            }
        }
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
