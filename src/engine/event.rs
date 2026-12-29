//! One rule event advances one immutable parent. Tree structure, imported
//! results and search targets belong to their respective hosts.
use crate::{
    game::{Game, Position, Status},
    moves::{Choice, Move},
    Id, Result,
};
use serde::{Deserialize, Serialize};

#[derive(Clone, Deserialize, Serialize)]
#[serde(tag = "kind", rename_all = "camelCase", deny_unknown_fields)]
pub enum RuleEvent {
    Move {
        actor: Id,
        r#move: Move,
        #[serde(default, skip_serializing_if = "std::ops::Not::not")]
        automatic: bool,
    },
    Chance {
        outcome: String,
    },
    Resign {
        actor: Id,
    },
    Timeout {
        actor: Id,
    },
    Draw {},
}

pub struct Applied<S> {
    pub position: Position<S>,
    #[cfg(all(feature = "training", not(target_arch = "wasm32")))]
    pub choice: Option<Choice>,
    pub label: String,
}

impl RuleEvent {
    /// A runtime can supply a choice already checked against this exact
    /// immutable parent. No part of that cache is accepted over the wire.
    pub fn apply<G: Game>(
        &self,
        game: &G,
        p: &Position<G::State>,
        checked: Option<Choice>,
    ) -> Result<Applied<G::State>> {
        let status = game.status(p);
        let seats = &game.info().seats;
        let seat = |id: Id| id.checked(seats.len()).ok_or("Unknown seat.");
        let (position, label) = match (self, status) {
            (_, Status::Terminal { .. }) => return Err("This game has ended.".into()),
            (Self::Chance { outcome }, Status::Chance { outcomes }) => {
                let available = outcomes
                    .into_iter()
                    .find(|o| &o.id == outcome)
                    .ok_or("Unknown chance outcome.")?;
                (game.resolve(p, outcome)?, available.label)
            }
            (Self::Chance { .. }, _) => return Err("No chance outcome is pending.".into()),
            (_, Status::Chance { .. }) => {
                return Err("Settle the pending chance outcome first.".into())
            }
            (
                Self::Move {
                    actor,
                    r#move,
                    automatic,
                },
                turn,
            ) => {
                let (expected, prepared) = match turn {
                    Status::Decision { actor } if !automatic => {
                        (actor, checked.filter(|c| c.r#move == *r#move))
                    }
                    Status::Forced { actor, choice } if *automatic && choice.r#move == *r#move => {
                        (actor, Some(choice))
                    }
                    _ => return Err("Invalid automatic move.".into()),
                };
                if *actor != expected {
                    return Err("It is another player's turn.".into());
                }
                let choice = match prepared {
                    Some(choice) => choice,
                    None => game.validate(p, r#move)?,
                };
                let position = game.play(p, &choice)?;
                let label = game
                    .transition(&position, r#move)
                    .unwrap_or_else(|| choice.label.clone());
                let label = if *automatic {
                    format!("{} · {label}", seats[actor.index()])
                } else {
                    label
                };
                return Ok(Applied {
                    position,
                    label,
                    #[cfg(all(feature = "training", not(target_arch = "wasm32")))]
                    choice: Some(choice),
                });
            }
            // Rewinds can retain multiple resignations, including between
            // forced passes. A resignation need not belong to the acting seat.
            (Self::Resign { actor }, _) => {
                let i = seat(*actor)?;
                (game.resign(p, i)?, format!("{} resigned", seats[i]))
            }
            (Self::Timeout { actor }, Status::Decision { actor: running }) if *actor == running => {
                let i = seat(*actor)?;
                (game.timeout(p, i)?, format!("{} ran out of time", seats[i]))
            }
            (Self::Timeout { .. }, _) => return Err("Only the running seat can time out.".into()),
            (Self::Draw {}, Status::Decision { .. }) => (game.draw(p)?, "Draw by agreement".into()),
            (Self::Draw {}, _) => return Err("A draw by agreement is unavailable.".into()),
        };
        Ok(Applied {
            position,
            label,
            #[cfg(all(feature = "training", not(target_arch = "wasm32")))]
            choice: None,
        })
    }
}
