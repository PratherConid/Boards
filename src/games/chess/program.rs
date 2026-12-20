//! The Base Definitions program runs during setup. Each piece then gets a private
//! namespace and reads the same immutable geometry and current position.
mod board;
mod inputs;
mod query;
mod sources;
pub(super) use board::BaseDefinitions;
pub(crate) use inputs::PieceInputs;
pub(crate) use sources::Sources;

use super::*;
use crate::datalog::{Budget, Facts, Program, Schema};
use inputs::Inputs;
use query::Dependencies;

pub(crate) const BASE_DEFINITIONS: &str = "base_definitions";

struct Piece {
    kind: i8,
    code: Program,
    attacks: usize,
    moves: usize,
    promote: Option<usize>,
    castle: Option<usize>,
    needed: Dependencies,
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
            needed: Dependencies::new(for_attacks, for_moves),
        })
    }

    fn source_index(&self, b: &Board, by: i8, source: u64) -> Option<usize> {
        let from = Id::new(source).checked(b.cells.len())?;
        (b.cells[from] == by * self.kind).then_some(from)
    }

    fn collect(
        &self,
        facts: &Facts,
        b: &Board,
        by: i8,
        game: &Chess,
        mut emit: impl FnMut(Step),
    ) -> Result<()> {
        let mut add = |from: u64, to: u64, promote: Option<i8>| -> Result<()> {
            let to = Id::new(to)
                .checked(b.cells.len())
                .ok_or("Destination is outside the board.")?;
            let Some(from) = self.source_index(b, by, from) else {
                return Ok(());
            };
            let target = b.cells[to];
            if from == to || (target != 0 && !game.can_capture(target, by)) {
                return Ok(());
            }
            emit(Step {
                from: from.into(),
                to: to.into(),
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
                    .find(|&p| p as u64 == row[2])
                    .ok_or("Invalid promotion piece.")?;
                add(row[0], row[1], Some(p))?;
            }
        }
        if let Some(id) = self.castle {
            for row in facts.rows(id) {
                let i = Id::new(row[0])
                    .checked(game.castles.len())
                    .ok_or("Invalid castle route.")?;
                let c = &game.castles[i];
                // A castling route still requires the original king and rook.
                if c.side == by
                    && b.cells[c.from.index()] == KING * by
                    && b.cells[c.rook.index()] == ROOK * by
                    && [c.to, c.landing]
                        .iter()
                        .all(|&j| j == c.from || j == c.rook || b.cells[j.index()] == 0)
                {
                    emit(Step {
                        from: c.from,
                        to: c.to,
                        promote: None,
                        castle: Some(i.into()),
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
    needed: Dependencies,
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
            let pawn = board.cells[Id::new(row[0]).checked(board.cells.len())?];
            (pawn.abs() == PAWN && seat(pawn) as u64 == row[1])
                .then_some((pawn, Id::new(row[2]).checked(board.cells.len())?))
        })
    }

    pub fn compile(
        base: BaseDefinitions,
        start: &Board,
        sources: &Sources,
        types: &Pieces,
    ) -> Result<Self> {
        let BaseDefinitions {
            mut schema,
            geometry,
        } = base;
        let inputs =
            Inputs::declare(&mut schema).map_err(|e| format!("Base Definitions program — {e}"))?;
        let mut pieces = vec![];
        let mut attack_inputs = vec![false; schema.len()];
        let mut move_inputs = attack_inputs.clone();
        for (kind, name) in types.names() {
            let source = match types.custom_piece(kind) {
                Some(piece) => piece.program.as_str(),
                None => sources.get(name),
            };
            let piece = Piece::compile(schema.clone(), kind, source)
                .map_err(|e| format!("{name} program — {e}"))?;
            // Extra pieces can only enter through the starting position. Validate
            // their programs, but skip unused kinds in every move and attack query.
            if !pieces::orthodox(kind) && !start.cells.iter().any(|p| p.abs() == kind) {
                continue;
            }
            for i in 0..schema.len() {
                attack_inputs[i] |= piece.needed.attacks[i];
                move_inputs[i] |= piece.needed.moves[i];
            }
            pieces.push(piece);
        }
        Ok(Self {
            geometry,
            schema,
            inputs,
            pieces,
            needed: Dependencies::new(attack_inputs, move_inputs),
        })
    }
}
