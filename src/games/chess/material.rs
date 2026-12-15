use super::*;

impl Chess {
    pub(super) fn orthodox_material(&self, b: &Board, side: i8) -> bool {
        let mine: Vec<_> = b
            .cells
            .iter()
            .map(|v| v * side)
            .filter(|&v| v > 0 && v != KING)
            .collect();
        if mine.is_empty() {
            return false;
        }
        if mine.iter().any(|&k| matches!(k, PAWN | ROOK | QUEEN)) {
            return true;
        }
        if mine.contains(&KNIGHT) {
            return mine.len() > 1
                || b.cells
                    .iter()
                    .any(|n| n * side < 0 && !matches!(n.abs(), KING | QUEEN));
        }
        if b.cells.iter().any(|v| matches!(v.abs(), PAWN | KNIGHT)) {
            return true;
        }
        let mut bishops = b
            .cells
            .iter()
            .enumerate()
            .filter(|(_, p)| p.abs() == BISHOP)
            .map(|(id, _)| self.geo.shade(id));
        let first = bishops.next();
        bishops.any(|shade| Some(shade) != first)
    }
    fn can_reach_pawn(&self, b: &Board, side: i8, mut blocked: Vec<bool>) -> bool {
        let mut pending = vec![b.royal(side)];
        while let Some(i) = pending.pop() {
            for d in self.geo.directions() {
                if let Some(j) = self.geo.offset(i, d) {
                    if blocked[j] || b.cells[j] == side * PAWN {
                        continue;
                    }
                    if b.cells[j] == -side * PAWN {
                        return true;
                    }
                    blocked[j] = true;
                    pending.push(j);
                }
            }
        }
        false
    }
    pub(super) fn sealed(&self, b: &Board) -> bool {
        if b.ep.is_some() || b.cells.iter().any(|n| !matches!(n.abs(), 0 | KING | PAWN)) {
            return false;
        }
        if self
            .movement
            .pawn_paths(b, "forward")
            .any(|(_, to)| b.cells[to].abs() != PAWN)
        {
            return false;
        }
        let mut blocked = [vec![false; b.cells.len()], vec![false; b.cells.len()]];
        for (pawn, to) in self.movement.pawn_paths(b, "pawnDiagonal") {
            if b.cells[to] == -pawn {
                return false;
            }
            blocked[seat(-pawn)][to] = true;
        }
        let [white, black] = blocked;
        !self.can_reach_pawn(b, 1, white) && !self.can_reach_pawn(b, -1, black)
    }
}
