//! Shared chessboard relations. Each game supplies its own extra setup facts
//! before the Base Definitions program is evaluated once.
use super::*;
use crate::graph::Graph;

/// Evaluated once, before the opening is finalized and the piece programs
/// are compiled. Setup and moves consult the same palace regions.
pub(in crate::chess) struct BaseDefinitions {
    pub(super) schema: Schema,
    pub(super) geometry: Facts,
}

impl Movement {
    pub(in crate::chess) fn palace_diagonals(&self) -> Vec<[Id; 2]> {
        let relation = self
            .schema
            .relation("palaceDiagonal", 3)
            .expect("validated palace relation");
        // Both directions are legal. Draw each segment once, even for overlapping palaces.
        let mut edges: Vec<_> = self
            .geometry
            .rows(relation)
            .filter(|row| row[0] < row[2])
            .map(|row| [Id::new(row[0]), Id::new(row[2])])
            .collect();
        edges.sort_unstable();
        edges.dedup();
        edges
    }
}

impl BaseDefinitions {
    pub fn compile(
        geo: &Geometry,
        board: &Graph,
        patterns: &Patterns,
        castles: &[Castle],
        sources: &Sources,
        types: &Pieces,
    ) -> Result<Self> {
        let (schema, geometry) = inputs::geometry(geo, board, patterns, castles, sources, types)
            .map_err(|e| format!("Base Definitions program — {e}"))?;
        Ok(Self { schema, geometry })
    }

    pub fn advisor_sites(&self) -> Result<[Vec<usize>; 2]> {
        let mut sites = [vec![], vec![]];
        for row in self
            .geometry
            .rows(self.schema.relation("palaceDiagonal", 3)?)
        {
            sites[row[1] as usize].push(row[0] as usize);
        }
        Ok(sites)
    }

    pub fn validate_palaces(&self, graph: &Graph, start: &Board, types: &Pieces) -> Result<()> {
        let palace = self.schema.relation("palace", 2)?;
        let diagonals = self.schema.relation("palaceDiagonal", 3)?;
        for (i, &piece) in start.cells.iter().enumerate() {
            let region = match piece.abs() {
                GENERAL => palace,
                ADVISOR => diagonals,
                _ => continue,
            };
            if !self
                .geometry
                .rows(region)
                .any(|r| r[0] == i as u64 && r[1] == seat(piece) as u64)
            {
                return Err(format!(
                    "Invalid {} at {}. Check its palace and palace center.",
                    types.name(piece),
                    graph.name(i)
                ));
            }
        }
        Ok(())
    }
}

impl Sources {
    pub(crate) fn board_rules(
        &self,
        geo: &Geometry,
        board: &Graph,
        mut schema: Schema,
        palace_centers: Option<[usize; 2]>,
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
        let home_half = schema.input("homeHalf", 2)?;
        let palace_center = schema.input("palaceCenter", 2)?;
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
        let coordinates = |id: usize| (board.vertices[id].position[0], geometry::rank(board, id));
        let middle = geometry::river(board);
        if let Some([white, black]) = palace_centers {
            facts.insert(palace_center, &[white, seat(1)]);
            facts.insert(palace_center, &[black, seat(-1)]);
        }
        for a in 0..board.len() {
            facts.insert(cell, &[a]);
            let (file, rank) = coordinates(a);
            if rank <= middle {
                facts.insert(home_half, &[a, seat(1)]);
            }
            if rank >= middle {
                facts.insert(home_half, &[a, seat(-1)]);
            }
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
