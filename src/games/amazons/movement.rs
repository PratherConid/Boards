//! Both phases query the same Queen program. The second query sees the
//! relocated queen as its sole source and the original cell as empty.
use super::*;
use crate::{
    chess::{
        evaluation_budget,
        geometry::Geometry,
        program::{PieceInputs, Sources},
    },
    datalog::{Budget, Facts, Program, Schema},
    graph::Graph,
};
use std::collections::BTreeMap;

pub(super) type Routes = BTreeMap<Id, BTreeMap<Id, Vec<Id>>>;

pub(super) struct Movement {
    geometry: Facts,
    schema: Schema,
    inputs: PieceInputs,
    blocked: usize,
    queen: Program,
    moves: usize,
    needed: Vec<bool>,
}

impl Movement {
    pub fn compile(geo: &Geometry, graph: &Graph, sources: &Sources) -> Result<Self> {
        let mut schema = Schema::default();
        schema.constant("queen", 1);
        let (mut schema, geometry) = sources
            .board_rules(geo, graph, schema, None, |_| {})
            .map_err(|e| format!("Base Definitions program — {e}"))?;
        let blocked = schema
            .input("blocked", 1)
            .map_err(|e| format!("Base Definitions program — {e}"))?;
        let inputs = PieceInputs::declare(&mut schema)
            .map_err(|e| format!("Base Definitions program — {e}"))?;
        let queen = schema
            .compile(sources.get("queen"))
            .map_err(|e| format!("Queen program — {e}"))?;
        let moves = schema
            .relation("pseudoLegalMove", 2)
            .map_err(|e| format!("Queen program — {e}"))?;
        let needed = queen.dependencies(&[moves]);
        Ok(Self {
            geometry,
            schema,
            inputs,
            blocked,
            queen,
            moves,
            needed,
        })
    }

    fn query(
        &self,
        cells: &[u64],
        actor: usize,
        shooter: Option<usize>,
        work: &mut Budget,
    ) -> Result<Vec<[usize; 2]>> {
        // Bound the cost of rebuilding inputs even if a tiny rule matches every cell.
        work.spend(cells.len())?;
        let mut facts = self.schema.facts(&self.geometry);
        let mut add = |id: usize, values: &[usize]| {
            if self.needed[id] {
                facts.insert(id, values);
            }
        };
        let inputs = &self.inputs;
        add(inputs.side, &[actor]);
        for (id, &piece) in cells.iter().enumerate() {
            if piece == 0 {
                add(inputs.empty, &[id]);
                add(inputs.available, &[id]);
                continue;
            }
            add(inputs.occupied, &[id]);
            if piece == ARROW {
                add(self.blocked, &[id]);
                continue;
            }
            add(inputs.piece, &[id, 1, Id::new(piece - 1).index()]);
            if piece == actor as u64 + 1 {
                add(inputs.friendly, &[id]);
                if shooter.is_none_or(|from| from == id) {
                    add(inputs.source, &[id]);
                }
            } else {
                add(inputs.enemy, &[id]);
            }
        }
        self.queen
            .run(&self.geometry, &mut facts, Some(&self.needed), work)?;
        let mut moves = Vec::new();
        for row in facts.rows(self.moves) {
            let cell = |n| {
                Id::new(n)
                    .checked(cells.len())
                    .ok_or("Move outside the board.")
            };
            let (from, to) = (cell(row[0])?, cell(row[1])?);
            // Edited rules cannot move an opponent, fire from a different queen,
            // capture a piece, or overwrite a previous arrow.
            if cells[from] == actor as u64 + 1
                && shooter.is_none_or(|id| id == from)
                && cells[to] == 0
            {
                moves.push([from, to]);
            }
        }
        Ok(moves)
    }

    pub fn routes(&self, cells: &mut [u64], actor: usize) -> Result<Routes> {
        let mut work = evaluation_budget(cells.len(), 5_000_000);
        let mut routes = Routes::new();
        for [from, to] in self.query(cells, actor, None, &mut work)? {
            cells.swap(from, to);
            let shots = self.query(cells, actor, Some(to), &mut work)?;
            cells.swap(from, to);
            if !shots.is_empty() {
                routes.entry(from.into()).or_default().insert(
                    to.into(),
                    shots
                        .into_iter()
                        .map(|[_, arrow]| Id::from(arrow))
                        .collect(),
                );
            }
        }
        Ok(routes)
    }
}
