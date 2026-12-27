//! The game tag selects exactly one optional payload. Only the tag and
//! `details` share the board view's namespace.
use crate::{
    chess::ChessMetadata,
    dots::DotsView,
    go::{GoMetadata, GoScoringView, GoView},
};

// Derive the fieldless ID for dispatch and setup from the same game list.
#[derive(serde::Serialize, strum::EnumDiscriminants)]
#[strum_discriminants(
    name(GameId),
    derive(serde::Serialize, strum::EnumString, strum::IntoStaticStr)
)]
#[strum_discriminants(strum(serialize_all = "kebab-case"), serde(into = "&'static str"))]
#[cfg_attr(feature = "view-types", derive(ts_rs::TS))]
#[serde(tag = "game", content = "details", rename_all = "kebab-case")]
pub enum GameView<'a> {
    Amazons,
    Checkers,
    Chess,
    Dots(DotsView<'a>),
    Go(GoView<'a>),
    Gomoku,
    Hex,
    Othello,
    QuantumGo(GoScoringView<'a>),
}

/// The initialization header already carries the game ID. A game with no
/// additional setup data sends null under the same metadata key.
#[derive(serde::Serialize)]
#[cfg_attr(feature = "view-types", derive(ts_rs::TS))]
#[serde(untagged)]
pub enum GameMetadata<'a> {
    Chess(ChessMetadata<'a>),
    Go(GoMetadata),
    None,
}
