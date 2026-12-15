use super::*;

pub(super) fn geometry(
    geo: &Geometry,
    board: &crate::graph::Graph,
    patterns: &Patterns,
    castles: &[Castle],
    sources: &Sources,
    pieces: &Pieces,
) -> Result<(Schema, Facts)> {
    let mut schema = Schema::default();
    for (kind, name) in pieces.names() {
        schema.constant(name, kind as usize);
    }
    let home = schema.input("home", 2)?;
    let home_half = schema.input("homeHalf", 2)?;
    let promotion = schema.input("promotion", 1)?;
    let castle = schema.input("castle", 5)?;
    sources.board_rules(geo, board, schema, |facts| {
        // Split the original embedding along the rank axis. A vertex right
        // on the midline belongs to both halves, including on odd-size boards.
        let rank = |a: usize| board.vertices[a].position.get(1).copied().unwrap_or(0.0);
        let (low, high) = (0..board.len())
            .map(rank)
            .fold((f64::INFINITY, f64::NEG_INFINITY), |(lo, hi), y| {
                (lo.min(y), hi.max(y))
            });
        let middle = low.midpoint(high);
        for a in 0..board.len() {
            if rank(a) <= middle {
                facts.insert(home_half, &[a, seat(1)]);
            }
            if rank(a) >= middle {
                facts.insert(home_half, &[a, seat(-1)]);
            }
        }
        for (a, &start) in patterns.pawn_homes.iter().enumerate() {
            if start != 0 {
                facts.insert(home, &[a, seat(start)]);
            }
        }
        for p in PROMOTIONS {
            facts.insert(promotion, &[p as usize]);
        }
        for (id, c) in castles.iter().enumerate() {
            facts.insert(
                castle,
                &[
                    id,
                    seat(c.side),
                    c.from.index(),
                    c.to.index(),
                    c.rook.index(),
                ],
            );
        }
    })
}

/// Relations common to pieces on chess-style boards. Each game supplies
/// the occupancy and availability facts according to its capture rules.
pub(crate) struct PieceInputs {
    pub source: usize,
    pub side: usize,
    pub piece: usize,
    pub empty: usize,
    pub occupied: usize,
    pub friendly: usize,
    pub enemy: usize,
    pub available: usize,
}

pub(super) struct Inputs {
    pub pieces: PieceInputs,
    ep: usize,
    right: usize,
    rook: usize,
    clear: usize,
}

impl PieceInputs {
    pub fn declare(s: &mut Schema) -> Result<Self> {
        Ok(Self {
            source: s.input("source", 1)?,
            side: s.input("side", 1)?,
            piece: s.input("piece", 3)?,
            empty: s.input("empty", 1)?,
            occupied: s.input("occupied", 1)?,
            friendly: s.input("friendly", 1)?,
            enemy: s.input("enemy", 1)?,
            available: s.input("available", 1)?,
        })
    }
}

impl Inputs {
    pub fn declare(s: &mut Schema) -> Result<Self> {
        Ok(Self {
            pieces: PieceInputs::declare(s)?,
            ep: s.input("enPassant", 1)?,
            right: s.input("right", 1)?,
            rook: s.input("rookAt", 1)?,
            clear: s.input("clearRoute", 1)?,
        })
    }

    pub fn fill(&self, facts: &mut Facts, needed: &[bool], b: &Board, by: i8, game: &Chess) {
        let mut add = |id: usize, values: &[usize]| {
            if needed[id] {
                facts.insert(id, values);
            }
        };
        add(self.pieces.side, &[seat(by)]);
        for (i, &p) in b.cells.iter().enumerate() {
            if p == 0 {
                add(self.pieces.empty, &[i]);
                add(self.pieces.available, &[i]);
                continue;
            }
            add(
                self.pieces.piece,
                &[i, p.unsigned_abs() as usize, seat(p.signum())],
            );
            add(self.pieces.occupied, &[i]);
            if p * by > 0 {
                add(self.pieces.friendly, &[i]);
                if p == by * ROOK {
                    add(self.rook, &[i]);
                }
            } else if game.can_capture(p, by) {
                add(self.pieces.enemy, &[i]);
                add(self.pieces.available, &[i]);
            }
        }
        if let Some(t) = b.ep.filter(|_| b.side == by) {
            add(self.ep, &[t.index()]);
        }
        for (i, c) in game.castles.iter().enumerate() {
            if c.side != by {
                continue;
            }
            if b.rights & c.right != 0 {
                add(self.right, &[i]);
            }
            if c.empty.iter().all(|&i| b.cells[i.index()] == 0) {
                add(self.clear, &[i]);
            }
        }
    }
}
