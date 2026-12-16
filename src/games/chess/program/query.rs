//! Query just the relations needed by a caller. Move generation and king
//! safety stay independent even when a piece defines unrelated attacks.
use super::*;

#[derive(Clone, Copy)]
enum Query {
    Attacks,
    Moves,
    Both,
}

pub(super) struct Dependencies {
    pub(super) attacks: Vec<bool>,
    pub(super) moves: Vec<bool>,
    both: Vec<bool>,
}

impl Dependencies {
    pub(super) fn new(attacks: Vec<bool>, moves: Vec<bool>) -> Self {
        let both = attacks.iter().zip(&moves).map(|(a, m)| *a || *m).collect();
        Self {
            attacks,
            moves,
            both,
        }
    }

    fn mask(&self, query: Query) -> &[bool] {
        match query {
            Query::Attacks => &self.attacks,
            Query::Moves => &self.moves,
            Query::Both => &self.both,
        }
    }
}

impl Chess {
    fn query(
        &self,
        b: &Board,
        by: i8,
        query: Query,
        work: &mut Budget,
        mut visit: impl FnMut(&Piece, &Facts) -> Result<bool>,
    ) -> Result<bool> {
        let m = &self.movement;
        let mut local = m.schema.facts(&m.geometry);
        m.inputs.fill(&mut local, m.needed.mask(query), b, by, self);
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
            let done = piece
                .code
                .run(
                    &m.geometry,
                    &mut local,
                    Some(piece.needed.mask(query)),
                    work,
                )
                .and_then(|()| visit(piece, &local))
                .map_err(|e| format!("{} program — {e}", self.pieces.name(piece.kind)))?;
            if done {
                return Ok(true);
            }
        }
        Ok(false)
    }

    pub(in crate::chess) fn attacked(
        &self,
        b: &Board,
        target: usize,
        by: i8,
        work: &mut Budget,
    ) -> Result<bool> {
        self.query(b, by, Query::Attacks, work, |p, facts| {
            Ok(facts
                .rows(p.attacks)
                .any(|r| r[1] == target as u64 && p.source_index(b, by, r[0]).is_some()))
        })
    }

    pub(in crate::chess) fn pseudo_legal(&self, b: &Board, work: &mut Budget) -> Result<Vec<Step>> {
        let mut moves = vec![];
        self.query(b, b.side, Query::Moves, work, |piece, facts| {
            piece.collect(facts, b, b.side, self, |step| moves.push(step))?;
            Ok(false)
        })?;
        Ok(moves)
    }

    /// Compute both relations in one pass per piece type, sharing any
    /// intermediate Datalog facts. Either side can be queried on its opponent's turn.
    pub(in crate::chess) fn visit_moves_and_attacks(
        &self,
        b: &Board,
        by: i8,
        mut on_move: impl FnMut(Step),
        mut on_attack: impl FnMut(usize, usize),
    ) -> Result<()> {
        self.query(b, by, Query::Both, &mut b.budget(), |piece, facts| {
            piece.collect(facts, b, by, self, &mut on_move)?;
            for row in facts.rows(piece.attacks) {
                if let (Some(from), Some(to)) = (
                    piece.source_index(b, by, row[0]),
                    Id::new(row[1]).checked(b.cells.len()),
                ) {
                    if from != to {
                        on_attack(from, to);
                    }
                }
            }
            Ok(false)
        })?;
        Ok(())
    }
}
