use super::*;

#[derive(Clone, Copy, PartialEq, Eq)]
pub struct Step {
    pub from: Id,
    pub to: Id,
    pub promote: Option<i8>,
    pub castle: Option<Id>,
}

#[derive(Clone, PartialEq, Eq, Hash)]
pub struct Key {
    cells: Vec<i8>,
    side: i8,
    rights: u8,
    ep: Option<Id>,
}

impl Chess {
    pub(super) fn can_capture(&self, target: i8, by: i8) -> bool {
        target * by < 0 && (!self.check_attack_on_king || target.abs() != KING)
    }

    pub(super) fn check(&self, b: &Board, side: i8, work: &mut Budget) -> Result<bool> {
        if !self.check_attack_on_king {
            return Ok(false);
        }
        self.attacked(b, b.king(side), -side, work)
    }

    fn safe(&self, b: &Board, m: Step, work: &mut Budget) -> Result<bool> {
        if let Some(id) = m.castle {
            let mut transit = b.clone();
            transit.cells[m.from.index()] = 0;
            for &i in &self.castles[id.index()].transit {
                if self.attacked(&transit, i.index(), -b.side, work)? {
                    return Ok(false);
                }
            }
        }
        Ok(!self.check(&self.advance(b, m), b.side, work)?)
    }

    pub(super) fn advance(&self, b: &Board, m: Step) -> Board {
        let Step {
            from,
            to,
            castle,
            promote,
        } = m;
        let mut cells = b.cells.clone();
        let piece = cells[from.index()].abs();
        let capture = castle.is_none() && cells[to.index()] != 0;
        cells[from.index()] = 0;
        if let Some(i) = castle {
            cells[self.castles[i.index()].rook.index()] = 0
        }
        cells[to.index()] = b.side * promote.unwrap_or(piece);
        if let Some(i) = castle {
            cells[self.castles[i.index()].landing.index()] = b.side * ROOK
        }
        // Only tiled boards have pawn homes and en passant. A double
        // advance crosses one rank in their grid or axial coordinates.
        let rank = i32::from(b.side);
        if piece == PAWN && b.ep == Some(to) {
            cells[self.geo.offset(to.index(), (0, -rank)).unwrap()] = 0
        }
        let mut rights = b.rights;
        for c in &self.castles {
            if piece == KING && b.side == c.side || from == c.rook || to == c.rook {
                rights &= !c.right
            }
        }
        let ep = if piece == PAWN && self.patterns.pawn_homes[from.index()] == b.side {
            let d = (0, rank);
            self.geo
                .offset(from.index(), d)
                .filter(|&via| b.cells[via] == 0 && self.geo.offset(via, d) == Some(to.index()))
                .map(Id::from)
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

    pub(super) fn legal(&self, b: &Board, work: &mut Budget) -> Result<Vec<Step>> {
        let mut moves = vec![];
        for m in self.pseudo_legal(b, work)? {
            if !self.check_attack_on_king || self.safe(b, m, work)? {
                moves.push(m);
            }
        }
        // A custom king may also be able to step to a castling destination.
        // A single selection sequence must identify a unique move.
        for (id, c) in self.castles.iter().enumerate() {
            if !c.select_rook && moves.iter().any(|m| m.castle == Some(id.into())) {
                moves.retain(|m| m.castle.is_some() || m.from != c.from || m.to != c.to);
            }
        }
        Ok(moves)
    }
}

impl Board {
    pub(super) fn key(&self, legal: &[Step]) -> Key {
        // A pinned pawn that cannot take en passant does not change repetition.
        let ep = self.ep.filter(|&to| {
            legal
                .iter()
                .any(|m| m.to == to && self.cells[m.from.index()].abs() == PAWN)
        });
        Key {
            cells: self.cells.clone(),
            side: self.side,
            rights: self.rights,
            ep,
        }
    }
}
