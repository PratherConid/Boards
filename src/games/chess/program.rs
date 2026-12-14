//! The Move Independent program runs during setup. Each piece then gets a private
//! namespace and reads the same immutable geometry and current position.
mod board;
mod inputs;
mod sources;
pub(crate) use inputs::PieceInputs;
pub(crate) use sources::Sources;

use super::*;
use crate::datalog::{Budget, Facts, Program, Schema};
use inputs::Inputs;

const MOVE_INDEPENDENT: &str = "move_independent";

struct Piece {
    kind: i8,
    code: Program,
    attacks: usize,
    moves: usize,
    promote: Option<usize>,
    castle: Option<usize>,
    for_attacks: Vec<bool>,
    for_moves: Vec<bool>,
}

impl Piece {
    fn compile(mut schema: Schema, kind: i8, source: &str) -> Result<Self> {
        let code = schema.compile(source)?;
        let attacks = schema.relation("attacks", 2)?;
        let moves = schema.relation("pseudoLegalMove", 2)?;
        let optional = |name: &str, arity, allowed| -> Result<Option<usize>> {
            if !schema.contains(name) {
                return Ok(None);
            }
            if kind != allowed {
                return Err(format!(
                    "{name} is only available to the {}.",
                    NAMES[allowed as usize]
                ));
            }
            Ok(Some(schema.relation(name, arity)?))
        };
        let promote = optional("promote", 3, PAWN)?;
        let castle = optional("castleMove", 1, KING)?;
        let mut outputs = vec![moves];
        outputs.extend(promote);
        outputs.extend(castle);
        let for_attacks = code.dependencies(&[attacks]);
        let for_moves = code.dependencies(&outputs);
        Ok(Self {
            kind,
            code,
            attacks,
            moves,
            promote,
            castle,
            for_attacks,
            for_moves,
        })
    }

    fn run(
        &self,
        geometry: &Facts,
        local: &mut Facts,
        attacks: bool,
        work: &mut Budget,
    ) -> Result<()> {
        let mask = if attacks {
            &self.for_attacks
        } else {
            &self.for_moves
        };
        self.code
            .run(geometry, local, Some(mask), work)
            .map_err(|e| format!("{} program — {e}", NAMES[self.kind as usize]))
    }

    fn collect(&self, facts: &Facts, b: &Board, game: &Chess, moves: &mut Vec<Step>) -> Result<()> {
        let mut add = |from: usize, to: usize, promote: Option<i8>| -> Result<()> {
            let Some(&target) = b.cells.get(to) else {
                return Err("Destination is outside the board.".into());
            };
            if b.cells.get(from) != Some(&(b.side * self.kind))
                || from == to
                || (target != 0 && !game.can_capture(target, b.side))
            {
                return Ok(());
            }
            moves.push(Step {
                from,
                to,
                promote,
                castle: None,
            });
            Ok(())
        };
        for row in facts.rows(self.moves) {
            add(row[0], row[1], None)?;
        }
        if let Some(id) = self.promote {
            for row in facts.rows(id) {
                let p = PROMOTIONS
                    .into_iter()
                    .find(|&p| p as usize == row[2])
                    .ok_or("Invalid promotion piece.")?;
                add(row[0], row[1], Some(p))?;
            }
        }
        if let Some(id) = self.castle {
            for row in facts.rows(id) {
                let i = row[0];
                let c = game.castles.get(i).ok_or("Invalid castle route.")?;
                // An edited rule cannot invent a missing rook or overwrite a piece.
                if c.side == b.side
                    && b.cells[c.from] == KING * b.side
                    && b.cells[c.rook] == ROOK * b.side
                    && [c.to, c.landing]
                        .iter()
                        .all(|&j| j == c.from || j == c.rook || b.cells[j] == 0)
                {
                    moves.push(Step {
                        from: c.from,
                        to: c.to,
                        promote: None,
                        castle: Some(i),
                    });
                }
            }
        }
        Ok(())
    }
}

pub(super) struct Movement {
    geometry: Facts,
    schema: Schema,
    inputs: Inputs,
    pieces: Vec<Piece>,
    attack_inputs: Vec<bool>,
    move_inputs: Vec<bool>,
}

impl Movement {
    /// Sealed-pawn adjudication runs only with the built-in programs.
    pub(super) fn pawn_paths<'a>(
        &'a self,
        board: &'a Board,
        relation: &str,
    ) -> impl Iterator<Item = (i8, usize)> + 'a {
        let id = self
            .schema
            .relation(relation, 3)
            .expect("default pawn relation");
        self.geometry.rows(id).filter_map(move |row| {
            let pawn = board.cells[row[0]];
            (pawn.abs() == PAWN && seat(pawn) == row[1]).then_some((pawn, row[2]))
        })
    }

    pub fn compile(
        geo: &Geometry,
        board: &crate::graph::Graph,
        patterns: &Patterns,
        castles: &[Castle],
        sources: &Sources,
    ) -> Result<Self> {
        let (mut schema, geometry) = inputs::geometry(geo, board, patterns, castles, sources)
            .map_err(|e| format!("Move Independent program — {e}"))?;
        let inputs =
            Inputs::declare(&mut schema).map_err(|e| format!("Move Independent program — {e}"))?;
        let mut pieces = vec![];
        let mut attack_inputs = vec![false; schema.len()];
        let mut move_inputs = attack_inputs.clone();
        for (k, &name) in NAMES.iter().enumerate().skip(1) {
            let piece = Piece::compile(schema.clone(), k as i8, sources.get(name))
                .map_err(|e| format!("{name} program — {e}"))?;
            for i in 0..schema.len() {
                attack_inputs[i] |= piece.for_attacks[i];
                move_inputs[i] |= piece.for_moves[i];
            }
            pieces.push(piece);
        }
        Ok(Self {
            geometry,
            schema,
            inputs,
            pieces,
            attack_inputs,
            move_inputs,
        })
    }
}

impl Chess {
    fn query(
        &self,
        b: &Board,
        by: i8,
        attacks: bool,
        work: &mut Budget,
        mut visit: impl FnMut(&Piece, &Facts) -> Result<bool>,
    ) -> Result<bool> {
        let m = &self.movement;
        let mut local = m.schema.facts(&m.geometry);
        let needed = if attacks {
            &m.attack_inputs
        } else {
            &m.move_inputs
        };
        m.inputs.fill(&mut local, needed, b, by, self);
        for piece in &m.pieces {
            local.clear(m.inputs.pieces.source);
            for (from, &p) in b.cells.iter().enumerate() {
                if p == piece.kind * by {
                    local.insert(m.inputs.pieces.source, &[from]);
                }
            }
            if local.rows(m.inputs.pieces.source).next().is_none() {
                continue;
            }
            piece.run(&m.geometry, &mut local, attacks, work)?;
            if visit(piece, &local)? {
                return Ok(true);
            }
        }
        Ok(false)
    }

    pub(super) fn attacked(
        &self,
        b: &Board,
        target: usize,
        by: i8,
        work: &mut Budget,
    ) -> Result<bool> {
        self.query(b, by, true, work, |p, facts| {
            Ok(facts
                .rows(p.attacks)
                .any(|r| r[1] == target && b.cells.get(r[0]) == Some(&(by * p.kind))))
        })
    }

    pub(super) fn pseudo_legal(&self, b: &Board, work: &mut Budget) -> Result<Vec<Step>> {
        let mut moves = vec![];
        self.query(b, b.side, false, work, |piece, facts| {
            piece
                .collect(facts, b, self, &mut moves)
                .map_err(|e| format!("{} program — {e}", NAMES[piece.kind as usize]))?;
            Ok(false)
        })?;
        Ok(moves)
    }
}
