use super::*;
use crate::ai::{Evaluate, Evaluation, Registration};

fn material(piece: i8) -> f32 {
    match piece.abs() {
        0 => 0.,
        PAWN | SOLDIER => 1.,
        ADVISOR | ELEPHANT => 2.,
        KNIGHT | BISHOP | HORSE => 3.,
        CANNON => 4.,
        ROOK | CHARIOT => 5.,
        QUEEN => 9.,
        KING | GENERAL => 12.,
        _ => 3.,
    }
}

impl Chess {
    fn material_only(&self, p: &Position<State>, _: &[usize], actions: &[usize]) -> Evaluation {
        let lead: f32 = p
            .state
            .board
            .cells
            .iter()
            .map(|&piece| piece.signum() as f32 * material(piece))
            .sum();
        Evaluation::duel(lead / 5., vec![0.; actions.len()])
    }

    // Activity matters more than a small material difference in the opening.
    // File and rank terms apply only to a grid with actual ranks.
    fn activity(&self, i: usize, piece: i8) -> f32 {
        let grid = match self.geo {
            Geometry::Rectangle(grid) | Geometry::Cylinder(grid) => grid,
            _ => return 0.,
        };
        let (x, y) = (i % grid.width, i / grid.width);
        let center =
            |x: usize, width: usize| x.min(width - x - 1) as f32 / (width / 2).max(1) as f32;
        let file = if matches!(self.geo, Geometry::Cylinder(_)) {
            0.5
        } else {
            center(x, grid.width)
        };
        let rank = center(y, grid.height);
        let progress = if piece > 0 { y } else { grid.height - 1 - y } as f32 / grid.height as f32;
        match piece.abs() {
            KNIGHT | HORSE => (file + rank) * 0.28,
            BISHOP => (file + rank) * 0.14,
            PAWN | SOLDIER => 0.45 * progress + 0.35 * rank * file,
            _ => 0.,
        }
    }
}

impl Evaluate for Chess {
    fn evaluators(&self) -> Vec<Registration<Self>> {
        vec![
            Registration::builtin("positional", "Positional", |_| Box::new(Self::positional)),
            Registration::builtin("material", "Material only", |_| {
                Box::new(Self::material_only)
            }),
            Registration::direct("random", "Random", Self::random_continuation),
        ]
    }
}

impl Chess {
    /// Draw from complete steps, so a piece with two destinations does
    /// not have the same probability as a piece with ten. Draw claims
    /// are commands, and are considered only after selecting that command.
    fn random_continuation(
        &self,
        p: &Position<State>,
        prefix: &[usize],
        rng: &mut Sampler,
    ) -> Result<Choice> {
        if prefix.is_empty() {
            return self.random_move(p, rng);
        }
        let claim = prefix[0] == self.info.finish() - 1;
        let steps = if claim {
            &p.state.claims
        } else {
            &p.state.moves
        };
        let matching: Vec<_> = steps
            .iter()
            .copied()
            .filter(|&step| self.selections(step, claim).starts_with(prefix))
            .collect();
        let immediate = claim && prefix.len() == 1 && self.can_claim_now(&p.state);
        let count = matching.len() + usize::from(immediate);
        if count == 0 {
            return Err("No legal chess move continues these selections.".into());
        }
        match matching.get(rng.index(count)) {
            Some(&step) => Ok(self.choice(step, claim)),
            None => self
                .choices(&p.state, prefix)
                .complete
                .ok_or_else(|| "Invalid draw claim.".into()),
        }
    }

    fn positional(&self, p: &Position<State>, prefix: &[usize], actions: &[usize]) -> Evaluation {
        let s = &p.state;
        let board = &s.board;
        let mut lead = board
            .cells
            .iter()
            .enumerate()
            .filter(|(_, piece)| **piece != 0)
            .map(|(i, &piece)| piece.signum() as f32 * (material(piece) + self.activity(i, piece)))
            .sum::<f32>();
        if s.in_check {
            lead -= board.side as f32 * 0.5;
        }
        let claim = self.info.finish() - 1;
        let mut prior = vec![0f32; self.info.finish() + 1];
        let mut threat = 0f32;
        // Score the exact actions produced by the rules, including a rook
        // selection for castling and a separate choice of promotion.
        for &m in &s.moves {
            let source = m.from.index();
            let piece = board.cells[source];
            let target = board.cells[m.to.index()];
            let capture = if target.signum() == -board.side {
                material(target)
            } else if piece.abs() == PAWN && board.ep == Some(m.to) {
                1.
            } else {
                0.
            };
            let gain = capture + m.promote.map_or(0., |k| material(k) - 1.);
            // Estimate immediate threats, discounting possible recaptures.
            threat = threat.max(gain - 0.6 * material(piece));
            let next = if prefix.is_empty() {
                Some(source)
            } else if prefix[0] == source {
                let selections = self.selections(m, false);
                selections
                    .strip_prefix(prefix)
                    .and_then(|path| path.first())
                    .copied()
            } else {
                None
            };
            if let Some(action) = next {
                let activity = self.activity(m.to.index(), piece) - self.activity(source, piece);
                let castle = if m.castle.is_some() { 1. } else { 0. };
                let preference = libm::logf(1. + gain) * 1.35 + activity * 2.8 + castle;
                // Sum policy mass over *complete* legal moves with this
                // prefix. Otherwise a queen with twenty destinations gets
                // as little exploration as a pawn with only one.
                prior[action] += libm::expf(preference);
            }
        }
        lead += board.side as f32 * threat * 0.55;
        prior[claim] = if s.can_win[seat(board.side)] && lead * board.side as f32 > 0. {
            libm::expf(-2.)
        } else {
            1.
        };
        let logits = actions
            .iter()
            .map(|&i| {
                if prior[i] > 0. {
                    libm::logf(prior[i])
                } else {
                    0.
                }
            })
            .collect();
        Evaluation::duel(lead / 5., logits)
    }
}
