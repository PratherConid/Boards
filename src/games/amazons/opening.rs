use super::*;
use crate::{
    chess::geometry::Geometry,
    graph::{Graph, Grid},
};
use std::collections::HashMap;

pub(super) struct Opening {
    pub cells: Vec<u64>,
    pub actor: Id,
}

impl Opening {
    pub fn new(
        geo: &Geometry,
        graph: &Graph,
        position: Option<String>,
        seed: Option<u32>,
    ) -> Result<Self> {
        if graph
            .vertices
            .iter()
            .any(|v| v.label.contains(char::is_whitespace))
        {
            return Err("Amazons position labels cannot contain whitespace.".into());
        }
        let cells = match (position, seed) {
            (Some(_), Some(_)) => return Err("Choose a custom or randomized position.".into()),
            (Some(text), None) => return Self::parse(graph, &text),
            (None, Some(seed)) => {
                if graph.len() < 8 {
                    return Err("Randomized Amazons needs 8 cells for four queens per side. Choose Custom or a larger board.".into());
                }
                let mut cells = vec![0; graph.len()];
                cells[..4].fill(1);
                cells[4..8].fill(2);
                Sampler(seed as u64).shuffle(&mut cells);
                cells
            }
            (None, None) => match geo {
                Geometry::Rectangle(grid) | Geometry::Cylinder(grid) => ordinary(*grid)?,
                _ => return Err("Ordinary Amazons needs a rectangular or cylindrical board. Choose Randomized or Custom.".into()),
            },
        };
        Ok(Self {
            cells,
            actor: 0.into(),
        })
    }

    pub fn text(&self, graph: &Graph) -> String {
        let mut lines = vec![if self.actor.index() == 0 { "w" } else { "b" }.to_string()];
        for (piece, symbol) in [(1, 'Q'), (2, 'q'), (ARROW, 'X')] {
            let entries: Vec<_> = self
                .cells
                .iter()
                .enumerate()
                .filter(|(_, &p)| p == piece)
                .map(|(id, _)| format!("{symbol}{}", graph.name(id)))
                .collect();
            if !entries.is_empty() {
                lines.push(entries.join(" "));
            }
        }
        lines.join("\n")
    }

    fn parse(graph: &Graph, text: &str) -> Result<Self> {
        let mut tokens = text.split_whitespace();
        let actor = match tokens.next() {
            Some("w") => 0,
            Some("b") => 1,
            _ => return Err("Start the position with w or b for the side to move.".into()),
        };
        let labels: HashMap<_, _> = (0..graph.len()).map(|id| (graph.name(id), id)).collect();
        let mut cells = vec![0; graph.len()];
        for token in tokens {
            let mut chars = token.chars();
            let piece = match chars.next() {
                Some('Q') => 1,
                Some('q') => 2,
                Some('X') => ARROW,
                _ => return Err("Use Q for White, q for Black and X for a blocked cell.".into()),
            };
            let cell = chars.as_str();
            let &id = labels
                .get(cell)
                .ok_or_else(|| format!("Unknown cell in {token}."))?;
            if cells[id] != 0 {
                return Err(format!("More than one piece at {cell}."));
            }
            cells[id] = piece;
        }
        if !cells.contains(&1) || !cells.contains(&2) {
            return Err("Enter at least one queen for each side.".into());
        }
        Ok(Self {
            cells,
            actor: actor.into(),
        })
    }
}

fn ordinary(grid: Grid) -> Result<Vec<u64>> {
    let Grid { width, height } = grid;
    let mut cells = vec![0; grid.len()];
    let (dx, dy) = (width / 3, height / 3);
    for (x, y) in [(dx, 0), (width - 1 - dx, 0), (0, dy), (width - 1, dy)] {
        for (rank, side) in [(y, 1), (height - 1 - y, 2)] {
            let cell = &mut cells[rank * width + x];
            if *cell != 0 {
                return Err("The ordinary queens overlap on this board. Choose a larger board or a different starting position.".into());
            }
            *cell = side;
        }
    }
    Ok(cells)
}
