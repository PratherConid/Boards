//! Label-based openings for hexagons and arbitrary embedded graphs.
use super::{
    opening::{Generation, Opening, Source},
    *,
};
use crate::graph::Graph;
use std::collections::HashMap;

impl Opening {
    pub fn labeled(
        graph: &Graph,
        geo: &Geometry,
        position: Option<String>,
        generation: Generation,
        pieces: &Pieces,
    ) -> Result<Self> {
        if graph
            .vertices
            .iter()
            .any(|v| v.label.contains(char::is_whitespace))
        {
            return Err("Chess position labels cannot contain whitespace.".into());
        }
        match (position, generation) {
            (Some(text), Generation::Chess(None)) => {
                let (side, cells) = parse(graph, geo, &text, pieces)?;
                Ok(Self::from_labeled(graph, side, cells, pieces))
            }
            (Some(_), _) => Err("Choose a custom or generated position.".into()),
            (None, generation) => Self::generated(graph, None, generation, pieces),
        }
    }

    pub(super) fn from_labeled(graph: &Graph, side: i8, cells: Vec<i8>, pieces: &Pieces) -> Self {
        let text = format_position(graph, side, &cells, pieces);
        Self::from_cells(side, cells, Source::Fixed(text))
    }
}

pub(super) fn format_position(graph: &Graph, side: i8, cells: &[i8], pieces: &Pieces) -> String {
    let turn = if side == 1 { "w" } else { "b" };
    let mut armies = [Vec::new(), Vec::new()];
    for (id, &piece) in cells.iter().enumerate() {
        if piece == 0 {
            continue;
        }
        let letter = pieces.symbol(piece);
        armies[seat(piece)].push(format!("{letter}{}", graph.name(id)));
    }
    format!("{turn}\n{}\n{}", armies[0].join(" "), armies[1].join(" "))
}

fn parse(graph: &Graph, geo: &Geometry, text: &str, pieces: &Pieces) -> Result<(i8, Vec<i8>)> {
    let mut tokens = text.split_whitespace();
    let side = match tokens.next() {
        Some("w") => 1,
        Some("b") => -1,
        _ => return Err("Start the position with w or b for the side to move.".into()),
    };
    let labels: HashMap<_, _> = (0..graph.len()).map(|id| (graph.name(id), id)).collect();
    let mut cells = vec![0; graph.len()];
    for token in tokens {
        let mut chars = token.chars();
        let symbol = chars.next().unwrap();
        let piece = pieces.kind(symbol)?;
        let cell = chars.as_str();
        let &id = labels
            .get(cell)
            .ok_or_else(|| format!("Unknown cell in {token}."))?;
        if cells[id] != 0 {
            return Err(format!("More than one piece at {cell}."));
        }
        if piece.abs() == PAWN
            && matches!(geo, Geometry::Hexagon(hex) if hex.promotion_cell(id, piece))
        {
            return Err(format!("Promote the pawn at {cell}."));
        }
        cells[id] = piece;
    }
    Board::validate_royals(&cells)?;
    Ok((side, cells))
}
