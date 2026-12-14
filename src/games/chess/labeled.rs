//! Label-based openings for hexagons and arbitrary embedded graphs.
use super::{
    opening::{Opening, BACK_RANK, PIECES},
    *,
};
use crate::graph::Graph;
use std::collections::HashMap;

impl Opening {
    pub fn labeled(
        graph: &Graph,
        geo: &Geometry,
        patterns: &Patterns,
        position: Option<String>,
        seed: Option<u32>,
    ) -> Result<Self> {
        if graph
            .vertices
            .iter()
            .any(|v| v.label.contains(char::is_whitespace))
        {
            return Err("Chess position labels cannot contain whitespace.".into());
        }
        let (side, cells) = match (position, seed) {
            (Some(_), Some(_)) => return Err("Choose a custom or randomized position.".into()),
            (Some(text), None) => parse(graph, geo, &text)?,
            (None, None) => (1, Self::ordinary(graph)?),
            (None, Some(seed)) => match geo {
                Geometry::Hexagon(hex) if hex.radius() >= 2 => {
                    (1, hex_opening::shuffled(hex, &patterns.pawn_homes, seed))
                }
                Geometry::Graph => (1, scatter(graph.len(), seed)?),
                _ => {
                    return Err(
                        "This board is too small for the opening. Enter a custom position.".into(),
                    )
                }
            },
        };
        Ok(Self {
            text: format_position(graph, side, &cells),
            board: Board {
                cells,
                side,
                rights: 0,
                ep: None,
                half: 0,
                full: 1,
            },
            castles: vec![],
        })
    }
}

fn scatter(n: usize, seed: u32) -> Result<Vec<i8>> {
    if n < 32 {
        return Err(format!("Randomized Chess needs 32 vertices for two full armies. This board has {n}. Choose Custom or a larger board."));
    }
    let mut cells = Vec::with_capacity(n);
    for side in [1, -1] {
        cells.extend(BACK_RANK.map(|p| side * p));
        cells.extend([side * PAWN; 8]);
    }
    cells.resize(n, 0);
    Sampler(seed as u64).shuffle(&mut cells);
    Ok(cells)
}

fn format_position(graph: &Graph, side: i8, cells: &[i8]) -> String {
    let turn = if side == 1 { "w" } else { "b" };
    let mut armies = [Vec::new(), Vec::new()];
    for (id, &piece) in cells.iter().enumerate() {
        if piece == 0 {
            continue;
        }
        let letter = opening::symbol(piece);
        armies[seat(piece)].push(format!("{letter}{}", graph.name(id)));
    }
    format!("{turn}\n{}\n{}", armies[0].join(" "), armies[1].join(" "))
}

fn parse(graph: &Graph, geo: &Geometry, text: &str) -> Result<(i8, Vec<i8>)> {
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
        let kind = PIECES
            .find(symbol.to_ascii_uppercase())
            .ok_or("Use K, Q, R, B, N or P for a piece.")? as i8;
        let piece = if symbol.is_ascii_uppercase() {
            kind
        } else {
            -kind
        };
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
    Board::validate_kings(&cells)?;
    Ok((side, cells))
}

impl Chess {
    // Test attempts against the same compiled program. Save the accepted
    // placement so a record never has to repeat the random search.
    pub(super) fn retry_scatter(&mut self, seed: u32) -> Result<()> {
        let mut work = self.start.budget();
        for attempt in 0..64 {
            if attempt != 0 {
                self.start.cells = scatter(self.info.board.len(), seed.wrapping_add(attempt))?;
            }
            if !self.check(&self.start, -self.start.side, &mut work)? {
                self.info.extra["resolved"]["position"] = Value::String(format_position(
                    &self.info.board,
                    self.start.side,
                    &self.start.cells,
                ));
                return Ok(());
            }
        }
        Err("Could not scatter the armies without leaving Black in check. Randomize again or enter a custom position.".into())
    }
}
