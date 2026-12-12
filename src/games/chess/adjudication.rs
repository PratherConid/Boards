use super::*;
use std::collections::HashSet;
impl Chess {
    fn material(&self, b: &Board, side: i8) -> bool {
        let mine: Vec<_> = b
            .cells
            .iter()
            .map(|v| v * side)
            .filter(|&v| v > 0 && v != KING)
            .collect();
        if mine.is_empty() {
            return false;
        }
        if self.geo.wrap || mine.iter().any(|&k| matches!(k, PAWN | ROOK | QUEEN)) {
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
        let w = self.geo.grid.width;
        let mut shades = [false; 2];
        for (i, p) in b.cells.iter().enumerate() {
            if p.abs() == BISHOP {
                shades[(i % w + i / w) % 2] = true
            }
        }
        shades[0] && shades[1]
    }
    fn can_reach_pawn(&self, b: &Board, side: i8) -> bool {
        let mut blocked = vec![false; b.cells.len()];
        for (i, &p) in b.cells.iter().enumerate() {
            if p == -side * PAWN {
                for d in self.geo.captures(-side) {
                    if let Some(j) = self.geo.offset(i, d) {
                        blocked[j] = true
                    }
                }
            }
        }
        let mut pending = vec![b.king(side)];
        while let Some(i) = pending.pop() {
            for &(d, _) in &self.geo.rays {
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
    fn sealed(&self, b: &Board) -> bool {
        if b.ep.is_some() || b.cells.iter().any(|n| !matches!(n.abs(), 0 | KING | PAWN)) {
            return false;
        }
        for (i, &n) in b.cells.iter().enumerate() {
            if n.abs() != PAWN {
                continue;
            }
            if self
                .geo
                .offset(i, (0, n as i32))
                .is_some_and(|j| b.cells[j].abs() != PAWN)
                || self
                    .geo
                    .captures(n)
                    .iter()
                    .any(|&d| self.geo.offset(i, d).is_some_and(|j| b.cells[j] == -n))
            {
                return false;
            }
        }
        !self.can_reach_pawn(b, 1) && !self.can_reach_pawn(b, -1)
    }
    pub(super) fn can_mate(&self, b: &Board, legal: &[Step]) -> [bool; 2] {
        if self.hex {
            return [b.has_piece(1), b.has_piece(-1)];
        }
        let mut forced = HashSet::new();
        let mut next;
        let mut moves;
        let mut current = b;
        let mut choices = legal;
        while choices.len() == 1 {
            if !forced.insert(self.key(current)) {
                return [false; 2];
            }
            next = self.advance(current, choices[0]);
            current = &next;
            moves = self.legal(current);
            choices = &moves;
        }
        if choices.is_empty() {
            let mate = self.check(current, current.side);
            return [mate && current.side < 0, mate && current.side > 0];
        }
        if self.sealed(current) {
            return [false; 2];
        }
        [self.material(current, 1), self.material(current, -1)]
    }
    pub(super) fn ending(&self, s: &State) -> Option<Outcome> {
        let b = &s.board;
        if s.moves.is_empty() {
            let winner = seat(-b.side);
            return Some(if self.check(b, b.side) {
                Outcome::new("checkmate", vec![winner], "Checkmate")
            } else {
                Outcome::new(
                    "stalemate",
                    if self.hex { vec![winner] } else { vec![] },
                    "Stalemate",
                )
            });
        }
        if !self.hex && s.can_mate == [false, false] {
            return Some(Outcome::new("dead-position", vec![], "Dead position"));
        }
        if b.half >= 150 {
            return Some(Outcome::new(
                "move-limit",
                vec![],
                "Seventy-five moves without a pawn move or capture",
            ));
        }
        if s.repeats() >= 5 {
            return Some(Outcome::new("repetition", vec![], "Fivefold repetition"));
        }
        None
    }
    pub(super) fn loss(
        &self,
        p: &Position<State>,
        actor: usize,
        timeout: bool,
    ) -> Result<Position<State>> {
        if actor > 1 || p.result.is_some() {
            return Err("That seat cannot resign.".into());
        }
        let winner = 1 - actor;
        let possible = p.state.can_mate[winner];
        let bare = !p.state.board.has_piece(if winner == 0 { 1 } else { -1 });
        let reason = match (timeout, possible, bare) {
            (true, true, _) => "Time expired",
            (true, false, true) => "Time expired against a bare king",
            (true, false, false) => "Time expired without a possible mate",
            (false, true, _) => "Resignation",
            (false, false, _) => "Resignation without a possible mate",
        };
        let mut next = p.clone();
        next.result = Some(Outcome::new(
            if timeout { "timeout" } else { "resignation" },
            if possible { vec![winner] } else { vec![] },
            reason,
        ));
        Ok(next)
    }
}
