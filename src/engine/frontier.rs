//! A player supplies one action at a time. A live move stops for the host
//! to commit it. A simulation can go on to the next decision or event.
use crate::{
    game::{Game, Position, Status},
    moves::Choice,
    sampling::ChanceTable,
    Id, Info, Result,
};
use std::rc::Rc;

/// The engine retains the pending selections. Their order identifies a
/// decision on a given board, including when two decisions have the same actor.
#[derive(Clone, PartialEq, Eq)]
pub struct ActionPoint {
    pub actor: usize,
    prefix: Vec<usize>,
}

pub enum MoveInput {
    Select(ActionPoint, Vec<usize>),
    Complete(Choice),
}

/// The engine returns the legal IDs at each decision. A consumer may
/// replace them with its own per-decision data while retaining the same transitions.
pub enum Frontier<D = Vec<usize>> {
    Decision(ActionPoint, D),
    Chance(ChanceTable),
    Terminal { winner: Option<usize> },
}

impl ActionPoint {
    pub fn new(actor: Id, prefix: Vec<usize>) -> Self {
        Self {
            actor: actor.index(),
            prefix,
        }
    }

    pub fn prefix(&self) -> &[usize] {
        &self.prefix
    }

    pub fn label<'a>(&self, info: &'a Info, action: usize) -> &'a str {
        if let Some(v) = info.board.vertices.get(action) {
            &v.label
        } else if action != info.finish() {
            &info.palette[action - info.board.len()].label
        } else if self.prefix.is_empty() {
            "Pass"
        } else {
            "Finish"
        }
    }

    pub fn choose<G: Game>(
        &self,
        game: &G,
        position: &Position<G::State>,
        action: usize,
    ) -> Result<MoveInput> {
        let mut path = Vec::with_capacity(self.prefix.len() + 1);
        path.extend_from_slice(&self.prefix);
        path.push(action);
        game.next_action(position, path)
    }
}

impl<D> Frontier<D> {
    /// Follow a legal edge. A pending selection shares the immutable position.
    /// Once a move commits, settle rule-driven moves but leave chance to the caller.
    pub fn advance<G: Game>(
        &self,
        game: &G,
        parent: &Rc<Position<G::State>>,
        action: usize,
    ) -> Result<(Rc<Position<G::State>>, Frontier)> {
        let mut next = match self {
            Self::Decision(point, _) => match point.choose(game, parent, action)? {
                MoveInput::Select(at, legal) => {
                    return Ok((Rc::clone(parent), Frontier::Decision(at, legal)))
                }
                MoveInput::Complete(choice) => game.play(parent, &choice)?,
            },
            Self::Chance(table) => game.resolve(parent, &table.ids()[action])?,
            Self::Terminal { .. } => unreachable!(),
        };
        let frontier = loop {
            match game.status(&next) {
                Status::Terminal { result } => {
                    let winner = match result.winners.as_slice() {
                        [seat] => Some(seat.index()),
                        _ => None,
                    };
                    break Frontier::Terminal { winner };
                }
                Status::Chance { outcomes } => break Frontier::Chance(ChanceTable::new(outcomes)?),
                Status::Forced { choice, .. } => next = game.play(&next, &choice)?,
                Status::Decision { actor } => {
                    // Stop even at a singleton. Playing through successive player
                    // turns with only one legal move could cycle forever.
                    let (legal, _) = game.inspect(&next, &[]).into_actions(game.info());
                    if legal.is_empty() {
                        return Err("No legal action at a player turn.".into());
                    }
                    break Frontier::Decision(ActionPoint::new(actor, vec![]), legal);
                }
            }
        };
        Ok((Rc::new(next), frontier))
    }
}
