use super::*;
use crate::ai::{Evaluate, Evaluation, Registration};

impl Evaluate for Quantum {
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
        let mut values = self.go.estimate(&p.state.world);
        if p.state.pending.is_none() && p.state.retries > 0 {
            let actor = p.actor.index();
            values[actor] -= 0.5 * (1. + values[actor]);
        }
        Evaluation { values, logits }
    }
}
