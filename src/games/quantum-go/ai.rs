use super::*;
use crate::ai::{Evaluate, Evaluation, Registration};

impl crate::go::GoScores for Quantum {
    fn final_scores(&self, p: &Position<State>) -> Vec<f64> {
        self.go.score(&p.state.world).seats
    }
}

impl Evaluate for Quantum {
    type Utility = crate::go::GoUtility;

    fn evaluators(&self) -> Vec<Registration<Self>> {
        vec![Registration::builtin(
            "area-space",
            "Area and open space",
            |_| Box::new(Self::area_and_space),
        )]
    }

    fn recovery_move(&self, p: &Position<State>) -> Option<Choice> {
        // A failed collapse can restore the exact same position. Even when
        // passing loses, an engine must not prefer an endless retry loop.
        (p.state.pending.is_none() && p.state.retries >= 3).then(Choice::pass)
    }

    fn ownership(&self, p: &Position<State>) -> Option<Vec<u64>> {
        // A pending choice can change several groups. Only count settled boards.
        p.state
            .pending
            .is_none()
            .then(|| self.go.control(p.state.world.cells()))
    }
}

impl Quantum {
    fn area_and_space(
        &self,
        p: &Position<State>,
        prefix: &[usize],
        actions: &[usize],
    ) -> Evaluation {
        let cells = p
            .state
            .pending
            .as_ref()
            .map_or(p.state.world.cells(), |turn| &turn.cells);
        let board = &self.info().board;
        let logits = actions
            .iter()
            .map(|&i| {
                if i == self.info().finish() {
                    return if prefix.is_empty() { -1.5 } else { 0. };
                }
                let open = board.adjacent(i).filter(|&j| cells[j] == 0).count();
                libm::logf(1. + open as f32) * 0.45
            })
            .collect();
        let mut forecast = self.go.estimate(&p.state.world);
        if p.state.pending.is_none() && p.state.retries > 0 {
            // Mix the retrying actor's prediction halfway toward a loss
            // against each opponent, preserving the other comparisons.
            let actor = p.actor.index();
            for ((a, b), rank) in crate::ai::pairwise::pairs(self.info().seats.len())
                .zip(forecast.pairwise_ahead.as_chunks_mut::<3>().0)
            {
                if actor == a || actor == b {
                    for v in rank.iter_mut() {
                        *v *= 0.5;
                    }
                    rank[if actor == a { 2 } else { 0 }] += 0.5;
                }
            }
        }
        Evaluation { forecast, logits }
    }
}
