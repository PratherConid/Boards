use super::*;
use crate::ai::{Evaluate, Evaluation, Registration};
use std::collections::VecDeque;

impl Hex {
    /// A path costs one per empty point, zero per friendly point.
    fn distances(&self, cells: &[u64], color: usize, start: &[Id]) -> Vec<usize> {
        let mut dist = vec![usize::MAX; cells.len()];
        let mut queue = VecDeque::new();
        let owner = color as u64 + 1;
        for &site in start {
            let i = site.index();
            if cells[i] == 0 || cells[i] == owner {
                dist[i] = usize::from(cells[i] == 0);
                queue.push_back(i);
            }
        }
        while let Some(i) = queue.pop_front() {
            for j in self.info.board.adjacent(i) {
                if cells[j] == owner && dist[j] > dist[i] {
                    dist[j] = dist[i];
                    queue.push_front(j);
                } else if cells[j] == 0 && dist[j] > dist[i] + 1 {
                    dist[j] = dist[i] + 1;
                    queue.push_back(j);
                }
            }
        }
        dist
    }

    // Prefer moves on a cheap connection for either side. Entering a
    // candidate from both ends counts that empty point twice.
    fn routes(&self, cells: &[u64], color: usize, logits: &mut [f32]) -> f32 {
        let (start, end) = &self.goals[color];
        let forward = self.distances(cells, color, start);
        let reverse = self.distances(cells, color, end);
        let distance = end
            .iter()
            .map(|id| forward[id.index()])
            .min()
            .unwrap_or(0)
            .min(cells.len());
        for (i, &cell) in cells.iter().enumerate() {
            if cell == 0 && forward[i] != usize::MAX && reverse[i] != usize::MAX {
                let extra = forward[i] + reverse[i] - 1 - distance;
                logits[i] += if distance == 1 && extra == 0 {
                    7.
                } else {
                    1.5 / (extra + 1) as f32
                };
            }
        }
        distance as f32
    }
}

impl Evaluate for Hex {
    type Utility = crate::ai::WinLoss;

    fn evaluators(&self) -> Vec<Registration<Self>> {
        vec![Registration::builtin(
            "connection-distance",
            "Connection distance",
            |_| Box::new(Self::connection_distance),
        )]
    }
}

impl Hex {
    fn connection_distance(
        &self,
        p: &Position<State>,
        _: &[usize],
        actions: &[usize],
    ) -> Evaluation {
        let cells = &p.state.cells;
        let mut priorities = vec![0.; cells.len()];
        let [a, b] = p
            .state
            .colors
            .map(|c| self.routes(cells, c.index(), &mut priorities));
        // Swap is an opening choice, outside the vertex range.
        let logits = actions
            .iter()
            .map(|&i| priorities.get(i).copied().unwrap_or(3.))
            .collect();
        Evaluation::duel((b - a) * 0.65, logits)
    }
}
