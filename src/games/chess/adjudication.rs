use super::*;
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};

/// Limits count moves per player. FEN and Board::half count individual plies.
#[derive(Deserialize, Serialize)]
#[serde(default, deny_unknown_fields)]
pub(super) struct DrawLimits {
    pub(super) claim: u64,
    pub(super) automatic: u64,
}

impl Default for DrawLimits {
    fn default() -> Self {
        Self {
            claim: 50,
            automatic: 75,
        }
    }
}

impl DrawLimits {
    pub(super) fn valid(n: u64) -> bool {
        (1..=9_007_199_254_740_991).contains(&n)
    }

    const INVALID: &'static str =
        "Chess draw limits must be positive whole numbers of moves per player.";

    pub(super) fn parse<'de, D: serde::Deserializer<'de>>(
        input: D,
    ) -> std::result::Result<Self, D::Error> {
        Self::deserialize(input).map_err(|_| serde::de::Error::custom(Self::INVALID))
    }

    pub(super) fn validate(&self) -> Result<()> {
        if !Self::valid(self.claim) || !Self::valid(self.automatic) {
            return Err(Self::INVALID.into());
        }
        Ok(())
    }

    pub(super) fn setting(&self) -> Setting {
        Setting::new(
            "No capture or pawn move",
            format!(
                "Claim after {}, automatic after {} (moves per player)",
                self.claim, self.automatic
            ),
        )
    }

    fn claimable(&self, half: u64) -> bool {
        half / 2 >= self.claim
    }
}

#[derive(Clone, Copy, PartialEq)]
enum Stalemate {
    Draw,
    Split,
}

#[derive(Clone, Copy, PartialEq)]
enum Material {
    Orthodox,
    Custom,
    AnyPiece,
}

pub(super) struct Adjudication {
    stalemate: Stalemate,
    material: Material,
}

impl Adjudication {
    pub const STANDARD: Self = Self {
        stalemate: Stalemate::Draw,
        material: Material::Orthodox,
    };
    pub const CYLINDER: Self = Self {
        stalemate: Stalemate::Draw,
        material: Material::AnyPiece,
    };
    pub const GRAPH: Self = Self {
        stalemate: Stalemate::Draw,
        material: Material::Custom,
    };
    pub const GLINSKI: Self = Self {
        stalemate: Stalemate::Split,
        material: Material::AnyPiece,
    };

    pub fn custom_movement(&mut self) {
        self.material = Material::Custom;
    }

    pub fn scores(&self, result: Option<&Outcome>, side: i8) -> Option<[f64; 2]> {
        if self.stalemate != Stalemate::Split || result?.kind != Termination::Stalemate {
            return None;
        }
        let mut scores = [0.75; 2];
        scores[seat(side)] = 0.25;
        Some(scores)
    }
}

impl Chess {
    // Capture ends play before generating replies or adjudicating draws.
    pub(super) fn royal_capture(board: Board, ply: usize, target: i8) -> Position<State> {
        let actor = seat(board.side);
        let winner = 1 - actor;
        let reason = if target.abs() == GENERAL {
            "General captured"
        } else {
            "King captured"
        };
        Position {
            state: State {
                board,
                history: vec![],
                moves: vec![],
                claims: vec![],
                can_win: [winner == 0, winner == 1],
                in_check: false,
                notation: None,
            },
            actor: actor.into(),
            ply,
            result: Some(Outcome::new(Termination::KingCapture, vec![winner], reason)),
        }
    }

    pub(super) fn can_claim_now(&self, s: &State) -> bool {
        self.draw_limits.claimable(s.board.half) || s.repeats() >= 3
    }

    pub(super) fn find_claims(&self, s: &mut State) {
        // A repeated position needs at least four plies per cycle.
        if !self.draw_limits.claimable(s.board.half + 1) && s.history.len() < 8 {
            return;
        }
        let mut seen = HashMap::new();
        for key in &s.history {
            *seen.entry(key.as_ref()).or_insert(0) += 1
        }
        for &m in &s.moves {
            let next = self.advance(&s.board, m);
            // An irreversible move resets both counts. Every remaining move
            // clears en passant, so its key needs no reply generation.
            if next.half == 0 {
                continue;
            }
            if self.draw_limits.claimable(next.half)
                || seen.get(&next.key(&[])).is_some_and(|&n| n >= 2)
            {
                s.claims.push(m)
            }
        }
    }

    fn no_moves(&self, b: &Board, in_check: bool) -> Outcome {
        let winner = seat(-b.side);
        if in_check {
            return Outcome::new(Termination::Checkmate, vec![winner], "Checkmate");
        }
        let winners = match self.adjudication.stalemate {
            Stalemate::Draw => vec![],
            Stalemate::Split => vec![winner],
        };
        Outcome::new(Termination::Stalemate, winners, "Stalemate")
    }

    pub(super) fn can_win(
        &self,
        b: &Board,
        legal: &[Step],
        work: &mut Budget,
    ) -> Result<[bool; 2]> {
        // Piece material, sealed pawns and even a bare king's reach depend
        // on the selected rules. Never infer a draw from orthodox heuristics.
        if !self.check_attack_on_king || self.adjudication.material == Material::Custom {
            return Ok([true, true]);
        }
        let mut forced = HashSet::new();
        let mut next;
        let mut moves;
        let mut current = b;
        let mut choices = legal;
        while choices.len() == 1 {
            if !forced.insert(current.key(choices)) {
                return Ok([false; 2]);
            }
            next = self.advance(current, choices[0]);
            current = &next;
            moves = self.legal(current, work)?;
            choices = &moves;
        }
        if choices.is_empty() {
            let outcome = self.no_moves(current, self.check(current, current.side, work)?);
            return Ok([
                outcome.winners.contains(&0.into()),
                outcome.winners.contains(&1.into()),
            ]);
        }
        if self.adjudication.stalemate == Stalemate::Draw && self.sealed(current) {
            return Ok([false; 2]);
        }
        // A single minor piece can still matter with wrapping or a partial
        // win for stalemate. In that case, only rule out a bare king.
        Ok([1, -1].map(|side| match self.adjudication.material {
            Material::Orthodox => self.orthodox_material(current, side),
            Material::AnyPiece => current.has_piece(side),
            Material::Custom => true,
        }))
    }
    pub(super) fn ending(&self, s: &State) -> Option<Outcome> {
        let b = &s.board;
        if s.moves.is_empty() {
            return Some(self.no_moves(b, s.in_check));
        }
        if s.can_win == [false, false] {
            return Some(Outcome::new(
                Termination::DeadPosition,
                vec![],
                "Dead position",
            ));
        }
        let limit = self.draw_limits.automatic;
        if b.half / 2 >= limit {
            let unit = if limit == 1 { "move" } else { "moves" };
            return Some(Outcome::new(
                Termination::MoveLimit,
                vec![],
                format!("{limit} {unit} per player without a capture or pawn move"),
            ));
        }
        if s.repeats() >= 5 {
            return Some(Outcome::new(
                Termination::Repetition,
                vec![],
                "Fivefold repetition",
            ));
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
        let possible = p.state.can_win[winner];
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
            if timeout {
                Termination::Timeout
            } else {
                Termination::Resignation
            },
            if possible { vec![winner] } else { vec![] },
            reason,
        ));
        Ok(next)
    }
}
