use super::*;
use crate::ai::{Evaluate, Evaluation, Registration};

impl Evaluate for Checkers {
    type Utility = crate::ai::WinLoss;

    fn evaluators(&self) -> Vec<Registration<Self>> {
        vec![Registration::builtin(
            "material-advancement",
            "Material and advancement",
            |_| Box::new(Self::material_and_advancement),
        )]
    }
}

impl Checkers {
    fn material_and_advancement(
        &self,
        p: &Position<State>,
        _: &[usize],
        actions: &[usize],
    ) -> Evaluation {
        let lead: f32 = p
            .state
            .cells
            .iter()
            .enumerate()
            .map(|(i, &piece)| {
                if piece.abs() != 1 {
                    return piece as f32;
                }
                let rank = i / self.grid.width;
                let advancement = if piece > 0 {
                    rank
                } else {
                    self.grid.height - 1 - rank
                };
                piece as f32 * (1. + 0.4 * advancement as f32 / self.grid.height as f32)
            })
            .sum();
        Evaluation::duel(lead / 3., vec![0.; actions.len()])
    }
}
