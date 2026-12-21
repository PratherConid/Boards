use super::*;
use crate::ai::{Evaluate, Evaluation, Registration};

impl Evaluate for Gomoku {
    type Utility = crate::ai::WinLoss;

    fn evaluators(&self) -> Vec<Registration<Self>> {
        vec![Registration::builtin(
            "line-threats",
            "Line threats",
            |_| Box::new(Self::line_threats),
        )]
    }
}

impl Gomoku {
    fn line_threats(&self, p: &Position<State>, _: &[usize], actions: &[usize]) -> Evaluation {
        let Some(black) = p.state.black else {
            return Evaluation::uniform(vec![0., 0.], actions);
        };
        let side = if p.actor == black { 1 } else { 2 };
        let mut best = [0f32; 2];
        let logits = actions
            .iter()
            .map(|&i| {
                let mut preference = 0f32;
                for (j, color) in [side, 3 - side].into_iter().enumerate() {
                    let runs = self.runs(&p.state.cells, i, color);
                    let win = runs.iter().any(|&length| self.wins(length));
                    let strength = runs.iter().map(|&n| (n - 1) as f32).fold(0f32, f32::max);
                    best[j] = best[j].max(if win { self.target as f32 } else { strength });
                    preference = preference.max(if win {
                        if j == 0 {
                            12.
                        } else {
                            9.
                        }
                    } else {
                        strength.min(6.) * if j == 0 { 1.1 } else { 0.95 }
                    });
                }
                preference
            })
            .collect();
        let advantage = (best[0] - best[1]) * 0.42;
        Evaluation::duel(
            if p.actor.index() == 0 {
                advantage
            } else {
                -advantage
            },
            logits,
        )
    }
}
