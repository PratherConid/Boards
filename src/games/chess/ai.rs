mod activity;
mod coverage;

use super::*;
use crate::ai::{Evaluate, Evaluation, Registration};
use activity::Activity;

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
}

impl Evaluate for Chess {
    fn evaluators(&self) -> Vec<Registration<Self>> {
        vec![
            Registration::prepared("positional", "Positional", Activity::new, Self::positional),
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

    fn positional(
        &self,
        activity: &Activity,
        p: &Position<State>,
        prefix: &[usize],
        actions: &[usize],
    ) -> Result<Evaluation> {
        let s = &p.state;
        let board = &s.board;
        let mut lead = board
            .cells
            .iter()
            .enumerate()
            .filter(|(_, piece)| **piece != 0)
            .map(|(i, &piece)| piece.signum() as f32 * (material(piece) + activity.bonus(i, piece)))
            .sum::<f32>();
        if s.in_check {
            lead -= board.side as f32 * 0.5;
        }
        lead += coverage::score(self, board)?;
        let (mut prior, best_gain) = self.move_priors(activity, s, prefix);
        let claim = self.info.finish() - 1;
        lead += board.side as f32 * best_gain;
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
        Ok(Evaluation::duel(lead / 5., logits))
    }

    fn move_priors(&self, activity: &Activity, s: &State, prefix: &[usize]) -> (Vec<f32>, f32) {
        let board = &s.board;
        let mut prior = vec![0f32; self.info.finish() + 1];
        let mut best_gain = 0f32;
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
            // Count the immediate material gain. MCTS evaluates legal recaptures
            // when it explores the opponent's replies.
            best_gain = best_gain.max(gain);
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
                let change = activity.bonus(m.to.index(), piece) - activity.bonus(source, piece);
                let castle = if m.castle.is_some() { 1. } else { 0. };
                let preference = libm::logf(1. + gain) * 1.35 + change * 2.8 + castle;
                // Sum policy mass over *complete* legal moves with this
                // prefix. Otherwise a queen with twenty destinations gets
                // as little exploration as a pawn with only one.
                prior[action] += libm::expf(preference);
            }
        }
        (prior, best_gain)
    }
}

#[test]
fn positional_counts_the_capture_and_recapture_on_their_own_turns() -> Result<()> {
    let game = Chess::new(json!({"fen": "3r4/7k/8/3r4/3Q4/8/8/6K1 w - - 0 1"}))?;
    let activity = Activity::new(&game);
    let mut position = game.initial()?;
    for (san, gain) in [("Qxd5", 5.), ("Rxd5", 9.)] {
        let (_, best_gain) = game.move_priors(&activity, &position.state, &[]);
        assert_eq!(best_gain, gain);
        let choice = game.validate(&position, &game.notation(&position, san)?)?;
        position = game.play(&position, &choice)?;
    }
    Ok(())
}
