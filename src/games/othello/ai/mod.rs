mod neural;

use super::*;
use crate::ai::{Evaluate, Evaluation, Registration};

impl Othello {
    fn distances(&self, i: usize) -> (usize, usize, usize) {
        let Grid { width, height } = self.grid;
        let x = i % width;
        let y = i / width;
        let corner = if x < width / 2 { 0 } else { width - 1 }
            + if y < height / 2 {
                0
            } else {
                (height - 1) * width
            };
        (x.min(width - 1 - x), y.min(height - 1 - y), corner)
    }

    /// A corner is stable. Adjacent squares are liabilities only while it is empty.
    fn square_weight(&self, cells: &[u64], i: usize) -> f32 {
        let (dx, dy, corner) = self.distances(i);
        if dx == 0 && dy == 0 {
            return 3.0;
        }
        if dx <= 1 && dy <= 1 && cells[corner] == 0 {
            return if dx == dy { -1.8 } else { -0.9 };
        }
        if dx == 0 || dy == 0 {
            0.45
        } else {
            0.0
        }
    }

    fn mobility_balance(&self, p: &Position<Discs>) -> f32 {
        let opponent = 2 - p.actor.index() as u64;
        let cells = &p.state.cells;
        let other = cells
            .iter()
            .enumerate()
            .filter(|&(i, &disc)| disc == 0 && self.captures(cells, i, opponent).next().is_some())
            .count();
        let difference = p.state.legal.len() as f32 - other as f32;
        if p.actor.index() == 0 {
            difference
        } else {
            -difference
        }
    }

    fn mobility(&self, p: &Position<Discs>, _: &[usize], actions: &[usize]) -> Evaluation {
        Evaluation::duel(self.mobility_balance(p) * 0.1, vec![0.; actions.len()])
    }

    fn corners(&self, p: &Position<Discs>, _: &[usize], actions: &[usize]) -> Evaluation {
        let Grid { width, height } = self.grid;
        let last = width * (height - 1);
        let corners = [0, width - 1, last, last + width - 1];
        let lead = corners
            .iter()
            .map(|&i| match p.state.cells[i] {
                1 => 1.,
                2 => -1.,
                _ => 0.,
            })
            .sum::<f32>();
        Evaluation::duel(
            0.5 * lead,
            actions
                .iter()
                .map(|i| if corners.contains(i) { 3. } else { 0. })
                .collect(),
        )
    }
}

impl Evaluate for Othello {
    type Utility = crate::ai::WinLoss;

    #[cfg(all(feature = "training", not(target_arch = "wasm32")))]
    fn occupancy(state: &Discs) -> Option<&[u64]> {
        Some(&state.cells)
    }

    #[cfg(all(feature = "training", not(target_arch = "wasm32")))]
    fn terminal_data(&self, p: &Position<Discs>) -> crate::ai::TerminalData {
        crate::ai::TerminalData {
            counts: vec![("counts", p.state.scores.to_vec())],
            ..Default::default()
        }
    }

    fn evaluators(&self) -> Vec<Registration<Self>> {
        vec![
            Registration::builtin("position-mobility", "Position and mobility", |_| {
                Box::new(Self::position_and_mobility)
            }),
            Registration::builtin("mobility", "Mobility", |_| Box::new(Self::mobility)),
            Registration::builtin("corners", "Corner control", |_| Box::new(Self::corners)),
            Registration::neural("neural", "Neural network", self.encoder()),
        ]
    }
}

impl Othello {
    fn position_and_mobility(
        &self,
        p: &Position<Discs>,
        _: &[usize],
        actions: &[usize],
    ) -> Evaluation {
        let s = &p.state;
        let phase = (s.scores[0] + s.scores[1]) as f32 / s.cells.len() as f32;
        let advantage: f32 = s
            .cells
            .iter()
            .enumerate()
            .filter(|(_, disc)| **disc != 0)
            .map(|(i, &disc)| self.square_weight(&s.cells, i) * if disc == 1 { 1. } else { -1. })
            .sum();
        let material = s.scores[0] as f32 - s.scores[1] as f32;
        let lead = advantage * 0.18
            + self.mobility_balance(p) * 0.07
            + material * (phase.powi(5) * 0.11 - 0.01);
        Evaluation::duel(
            lead,
            actions
                .iter()
                .map(|&i| self.square_weight(&s.cells, i))
                .collect(),
        )
    }
}
