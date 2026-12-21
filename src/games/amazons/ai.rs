use super::*;
use crate::ai::{Evaluate, Evaluation, Registration};

use std::collections::VecDeque;

impl Amazons {
    fn range(&self, cells: &[u64], color: u64) -> Vec<usize> {
        let mut queue = VecDeque::new();
        let mut dist = vec![usize::MAX; cells.len()];
        for (i, &piece) in cells.iter().enumerate() {
            if piece == color {
                queue.push_back(i);
                dist[i] = 0;
            }
        }
        while let Some(i) = queue.pop_front() {
            for j in self.info.board.adjacent(i) {
                if cells[j] == 0 && dist[j] == usize::MAX {
                    dist[j] = dist[i] + 1;
                    queue.push_back(j);
                }
            }
        }
        dist
    }
}

impl Evaluate for Amazons {
    type Utility = crate::ai::WinLoss;

    fn evaluators(&self) -> Vec<Registration<Self>> {
        vec![Registration::builtin(
            "territory-distance",
            "Territory by distance",
            |_| Box::new(Self::territory_by_distance),
        )]
    }
}

impl Amazons {
    fn territory_by_distance(&self, p: &Board, prefix: &[usize], actions: &[usize]) -> Evaluation {
        // Distances in free space approximate territory without a second
        // Datalog query. A fully separated region is more decisive.
        let cells = &p.state.cells;
        let [a, b] = [1, 2].map(|color| self.range(cells, color));
        let advantage = |i: usize| {
            if a[i] == b[i] {
                return 0.;
            }
            let magnitude = if a[i].max(b[i]) == usize::MAX {
                1.
            } else {
                0.35
            };
            if a[i] < b[i] {
                magnitude
            } else {
                -magnitude
            }
        };
        let lead = (0..cells.len())
            .filter(|&i| cells[i] == 0)
            .map(advantage)
            .sum::<f32>();
        let side = if p.actor.index() == 0 { 1. } else { -1. };
        let logits = actions
            .iter()
            .map(|&i| match prefix {
                [_] => {
                    self.info
                        .board
                        .adjacent(i)
                        .filter(|&j| cells[j] == 0)
                        .count() as f32
                        * 0.25
                }
                [_, _] => -side * advantage(i),
                _ => 0.,
            })
            .collect();
        Evaluation::duel(lead / (cells.len() as f32).sqrt(), logits)
    }
}
