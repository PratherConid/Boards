//! Short-lived projections. Borrow strings and board data until the host
//! serializes the view, without retaining a second copy on the position.
use crate::{game_views::GameView, Id};
use serde::Serialize;
use std::borrow::Cow;

/// One optional piece per vertex, in board order.
pub type PieceViews<'a> = Vec<Option<PieceView<'a>>>;

#[derive(Clone, Serialize)]
#[cfg_attr(feature = "view-types", derive(ts_rs::TS), ts(optional_fields))]
#[serde(rename_all = "camelCase")]
pub struct PieceView<'a> {
    pub kind: &'a str,
    pub color: usize,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub label: Option<Cow<'a, str>>,
    /// Short glyph for a game-defined piece without built-in artwork.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub symbol: Option<char>,
    /// A legal selection can capture this piece even if it lands elsewhere.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub capture_target: Option<bool>,
}

impl<'a> PieceView<'a> {
    pub fn new(kind: &'a str, color: usize) -> Self {
        Self {
            kind,
            color,
            label: None,
            symbol: None,
            capture_target: None,
        }
    }
}

pub fn pieces<'a>(cells: &[u64], kind: &'a str) -> PieceViews<'a> {
    cells
        .iter()
        .map(|&n| {
            n.checked_sub(1)
                .map(|color| PieceView::new(kind, Id::new(color).index()))
        })
        .collect()
}

pub fn stones<'a>(cells: &[u64], labels: &[&'a str]) -> PieceViews<'a> {
    let mut stones = pieces(cells, "stone");
    for stone in stones.iter_mut().flatten() {
        stone.label = Some(labels[stone.color].into());
    }
    stones
}

#[derive(Serialize)]
#[cfg_attr(feature = "view-types", derive(ts_rs::TS), ts(optional_fields))]
#[serde(rename_all = "camelCase")]
pub struct BoardView<'a> {
    #[serde(flatten)]
    pub game: GameView<'a>,
    pub pieces: PieceViews<'a>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub scores: Option<Vec<f64>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub seat_colors: Option<Vec<i64>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub notice: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[cfg_attr(feature = "view-types", ts(as = "Option<Vec<usize>>"))]
    pub highlighted: Option<Cow<'a, [Id]>>,
}

impl<'a> BoardView<'a> {
    pub fn new(game: GameView<'a>, pieces: PieceViews<'a>) -> Self {
        Self {
            game,
            pieces,
            scores: None,
            seat_colors: None,
            notice: None,
            highlighted: None,
        }
    }
}
