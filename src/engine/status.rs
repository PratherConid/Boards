use crate::{moves::Choice, Id};
use serde::Serialize;

/// Recorded and Forfeit are also valid for outcomes imported by the host.
#[derive(Clone, Copy, Debug, Eq, PartialEq, Hash, Serialize, serde::Deserialize)]
#[cfg_attr(feature = "view-types", derive(ts_rs::TS, strum::VariantArray))]
#[serde(rename_all = "kebab-case")]
pub enum Termination {
    Goal,
    Checkmate,
    KingCapture,
    Stalemate,
    DeadPosition,
    NoMoves,
    BoardFull,
    Passes,
    Score,
    MoveLimit,
    Repetition,
    Claim,
    Agreement,
    Resignation,
    Timeout,
    Forfeit,
    Recorded,
}

#[derive(Clone, Serialize, serde::Deserialize, PartialEq, Debug)]
#[serde(deny_unknown_fields)]
#[cfg_attr(
    feature = "view-types",
    derive(ts_rs::TS),
    ts(optional_fields, rename = "GameResult")
)]
pub struct Outcome {
    pub kind: Termination,
    /// Winning seat indices. A draw or solo resignation has no winner.
    #[cfg_attr(feature = "view-types", ts(as = "Vec<usize>"))]
    pub winners: Vec<Id>,
    /// Display text only.
    pub reason: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub margin: Option<f64>,
}
impl Outcome {
    pub fn new(kind: Termination, winners: Vec<usize>, reason: impl Into<String>) -> Self {
        Self {
            kind,
            winners: winners.into_iter().map(Id::from).collect(),
            reason: reason.into(),
            margin: None,
        }
    }
}

#[derive(Serialize)]
#[cfg_attr(
    feature = "view-types",
    derive(ts_rs::TS),
    ts(rename = "ChanceOutcome")
)]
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
#[cfg_attr(
    feature = "view-types",
    derive(ts_rs::TS),
    ts(rename = "PositionStatus")
)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum Status<'a> {
    Decision {
        #[cfg_attr(feature = "view-types", ts(as = "usize"))]
        actor: Id,
    },
    Forced {
        #[cfg_attr(feature = "view-types", ts(as = "usize"))]
        actor: Id,
        choice: Choice,
    },
    Chance {
        outcomes: Vec<Chance>,
    },
    Terminal {
        result: &'a Outcome,
    },
}

/// Opaque handles retain the full ID range. Seats index the game's local seat table.
#[derive(Serialize)]
#[cfg_attr(feature = "view-types", derive(ts_rs::TS))]
pub struct StoredPosition<'a> {
    #[cfg_attr(feature = "view-types", ts(type = "Id64"))]
    pub handle: Id,
    #[cfg_attr(feature = "view-types", ts(type = "Id64"))]
    pub checkpoint: Id,
    pub status: Status<'a>,
    pub ply: usize,
    #[cfg_attr(feature = "view-types", ts(as = "&'a [usize]"))]
    pub resigned: &'a [Id],
}
