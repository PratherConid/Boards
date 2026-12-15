//! Shared chessboard relations. Each game supplies its own extra setup facts
//! before the Base Definitions program is evaluated once.
use super::*;
use crate::graph::Graph;

impl Sources {
    pub(crate) fn board_rules(
        &self,
        geo: &Geometry,
        board: &Graph,
        mut schema: Schema,
        populate: impl FnOnce(&mut Facts),
    ) -> Result<(Schema, Facts)> {
        schema.constant("white", seat(1));
        schema.constant("black", seat(-1));
        let link = schema.input("link", 2)?;
        let cell = schema.input("cell", 1)?;
        let step = schema.input("step", 3)?;
        let axis = schema.input("axis", 1)?;
        let diagonal = schema.input("diagonalDir", 1)?;
        let bend = schema.input("bend", 2)?;
        let higher = schema.input("higher", 2)?;
        let same_file = schema.input("sameFile", 2)?;
        let same_rank = schema.input("sameRank", 2)?;
        let base = Facts::default();
        let mut facts = schema.facts(&base);
        let axes = geo.axes().len();
        for d in 0..axes {
            let next = (d + 1) % axes;
            facts.insert(axis, &[d]);
            facts.insert(diagonal, &[axes + d]);
            facts.insert(bend, &[d, next]);
            facts.insert(bend, &[next, d]);
        }
        // Compare adjacent vertices in the original embedding. A one-dimensional
        // board has a single rank, so no edge points forward for either side.
        let coordinates = |id: usize| {
            let point = &board.vertices[id].position;
            (point[0], point.get(1).copied().unwrap_or(0.0))
        };
        for a in 0..board.len() {
            facts.insert(cell, &[a]);
            let (file, rank) = coordinates(a);
            for to in board.adjacent(a) {
                if matches!(geo, Geometry::Graph) {
                    facts.insert(link, &[a, to]);
                }
                let (target_file, target_rank) = coordinates(to);
                if file == target_file {
                    facts.insert(same_file, &[a, to]);
                }
                if rank == target_rank {
                    facts.insert(same_rank, &[a, to]);
                } else if rank < target_rank {
                    facts.insert(higher, &[a, to]);
                }
            }
            for (d, offset) in geo.directions().enumerate() {
                if let Some(t) = geo.offset(a, offset) {
                    facts.insert(step, &[a, d, t]);
                }
            }
        }
        populate(&mut facts);
        // Compile the extension separately so all default relations are read-only.
        let mut work = evaluation_budget(board.len(), 3_000_000);
        for source in [self.get(BASE_DEFINITIONS), self.extension.as_str()] {
            if source.is_empty() {
                continue;
            }
            let program = schema.compile(source)?;
            for output in ["attacks", "pseudoLegalMove", "promote", "castleMove"] {
                if schema.contains(output) {
                    return Err(format!("{output} is a piece output."));
                }
            }
            program.run(&base, &mut facts, None, &mut work)?;
        }
        Ok((schema, facts))
    }
}
