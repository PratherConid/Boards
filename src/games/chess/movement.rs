use super::*;
use geometry::Dir;

#[derive(Clone, Copy)]
pub struct Step {
    pub from: usize,
    pub to: usize,
    pub promote: Option<i8>,
    pub castle: Option<usize>,
}
impl Step {
    fn new(from: usize, to: usize) -> Self {
        Self {
            from,
            to,
            promote: None,
            castle: None,
        }
    }
}
#[derive(Clone, PartialEq, Eq, Hash)]
pub struct Key {
    cells: Vec<i8>,
    side: i8,
    rights: u8,
    ep: Option<usize>,
}

impl Chess {
    fn ray(&self, from: usize, d: Dir) -> impl Iterator<Item = usize> + '_ {
        std::iter::successors(self.geo.offset(from, d), move |&at| self.geo.offset(at, d))
            .take_while(move |&at| at != from)
    }
    fn attacked(&self, b: &Board, target: usize, by: i8) -> bool {
        let piece = |d| self.geo.offset(target, d).map_or(0, |i| b.cells[i] * by);
        if self
            .geo
            .captures(by)
            .iter()
            .any(|&(x, y)| piece((-x, -y)) == PAWN)
        {
            return true;
        }
        if self.geo.leaps.iter().any(|&d| piece(d) == KNIGHT) {
            return true;
        }
        for &(d, kind) in &self.geo.rays {
            for (distance, i) in self.ray(target, d).enumerate() {
                let n = b.cells[i] * by;
                if n == 0 {
                    continue;
                }
                if n == QUEEN || n == kind || distance == 0 && n == KING {
                    return true;
                }
                break;
            }
        }
        false
    }
    pub(super) fn check(&self, b: &Board, side: i8) -> bool {
        self.attacked(b, b.king(side), -side)
    }
    fn pawn_moves(&self, b: &Board, from: usize, moves: &mut Vec<Step>) {
        let d = (0, b.side as i32);
        let mut add = |to| {
            let step = Step::new(from, to);
            if self.geo.offset(to, d).is_none() {
                moves.extend(PROMOTIONS.map(|kind| Step {
                    promote: Some(kind),
                    ..step
                }))
            } else {
                moves.push(step)
            }
        };
        if let Some(to) = self.geo.offset(from, d).filter(|&i| b.cells[i] == 0) {
            add(to);
            if self.geo.starts[from] == b.side {
                if let Some(second) = self.geo.offset(to, d).filter(|&i| b.cells[i] == 0) {
                    add(second)
                }
            }
        }
        for direction in self.geo.captures(b.side) {
            if let Some(i) = self.geo.offset(from, direction) {
                if b.cells[i] * b.side < 0 && b.cells[i].abs() != KING || Some(i) == b.ep {
                    add(i)
                }
            }
        }
    }
    fn piece_moves(&self, b: &Board, from: usize, kind: i8, moves: &mut Vec<Step>) {
        if kind == PAWN {
            return self.pawn_moves(b, from, moves);
        }
        let start = moves.len();
        let mut add = |to| {
            if !self.geo.wrap || !moves[start..].iter().any(|m| m.to == to) {
                moves.push(Step::new(from, to))
            }
        };
        if kind == KNIGHT {
            for &d in &self.geo.leaps {
                if let Some(to) = self
                    .geo
                    .offset(from, d)
                    .filter(|&i| b.cells[i] * b.side <= 0 && b.cells[i].abs() != KING)
                {
                    add(to)
                }
            }
            return;
        }
        for &(d, slider) in &self.geo.rays {
            if kind != slider && kind != KING && kind != QUEEN {
                continue;
            }
            for to in self.ray(from, d) {
                let n = b.cells[to];
                if n * b.side > 0 || n.abs() == KING {
                    break;
                }
                add(to);
                if n != 0 || kind == KING {
                    break;
                }
            }
        }
        if kind == KING && b.rights != 0 {
            let mut transit = b.clone();
            transit.cells[from] = 0;
            for (id, c) in self.castles.iter().enumerate() {
                if c.from == from
                    && c.side == b.side
                    && b.rights & c.right != 0
                    && b.cells[c.rook] == b.side * ROOK
                    && c.empty.iter().all(|&i| b.cells[i] == 0)
                    && c.transit
                        .iter()
                        .all(|&i| !self.attacked(&transit, i, -b.side))
                {
                    moves.push(Step {
                        castle: Some(id),
                        ..Step::new(from, c.to)
                    })
                }
            }
        }
    }
    pub(super) fn advance(&self, b: &Board, m: Step) -> Board {
        let Step {
            from,
            to,
            castle,
            promote,
        } = m;
        let mut cells = b.cells.clone();
        let piece = cells[from].abs();
        let capture = castle.is_none() && cells[to] != 0;
        cells[from] = 0;
        if let Some(i) = castle {
            cells[self.castles[i].rook] = 0
        }
        cells[to] = b.side * promote.unwrap_or(piece);
        if let Some(i) = castle {
            cells[self.castles[i].landing] = b.side * ROOK
        }
        if piece == PAWN && b.ep == Some(to) {
            cells[self.geo.offset(to, (0, -b.side as i32)).unwrap()] = 0
        }
        let mut rights = b.rights;
        for c in &self.castles {
            if piece == KING && b.side == c.side || from == c.rook || to == c.rook {
                rights &= !c.right
            }
        }
        let ep = if piece == PAWN && self.geo.offset(from, (0, b.side as i32 * 2)) == Some(to) {
            self.geo.offset(from, (0, b.side as i32))
        } else {
            None
        };
        Board {
            cells,
            side: -b.side,
            rights,
            ep,
            half: if piece == PAWN || capture {
                0
            } else {
                b.half + 1
            },
            full: b.full + u64::from(b.side < 0),
        }
    }
    pub(super) fn legal(&self, b: &Board) -> Vec<Step> {
        let mut moves = vec![];
        for (i, &piece) in b.cells.iter().enumerate() {
            if piece * b.side > 0 {
                self.piece_moves(b, i, piece.abs(), &mut moves)
            }
        }
        moves.retain(|&m| !self.check(&self.advance(b, m), b.side));
        moves
    }
    pub(super) fn key(&self, b: &Board) -> Key {
        let ep = b.ep.filter(|&to| {
            self.geo.captures(b.side).iter().any(|&(x, y)| {
                self.geo.offset(to, (-x, -y)).is_some_and(|from| {
                    b.cells[from] == PAWN * b.side
                        && !self.check(&self.advance(b, Step::new(from, to)), b.side)
                })
            })
        });
        Key {
            cells: b.cells.clone(),
            side: b.side,
            rights: b.rights,
            ep,
        }
    }
}
