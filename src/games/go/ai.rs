use super::*;
use crate::ai::{Evaluate, Evaluation};

impl Go {
    pub(crate) fn control(&self, cells: &[u64]) -> Vec<u64> {
        let mut control = cells.to_vec();
        for (color, region) in self.territory(cells) {
            for i in region {
                control[i.index()] = color;
            }
        }
        control
    }

    /// Score from the configured ownership mapping. Reduce the influence of
    /// unsettled territory early, when one stone can surround a whole board.
    pub(crate) fn estimate(&self, world: &World) -> Vec<f32> {
        let (scores, _) = self.score(world);
        let size = world.cells().len() as f64;
        let density = world.board.occupied() as f64 / size;
        let scale = size.sqrt().max(1.);
        let mut values = Vec::with_capacity(scores.len());
        for (s, &score) in scores.iter().enumerate() {
            if world.resigned.contains(&s.into()) {
                values.push(-1.);
                continue;
            }
            let rival = scores
                .iter()
                .enumerate()
                .filter(|(i, _)| *i != s && !world.resigned.contains(&(*i).into()))
                .map(|(_, &v)| v)
                .reduce(f64::max)
                .unwrap_or(score);
            values.push(libm::tanh((score - rival) / scale) as f32 * (0.12 + 0.8 * density as f32));
        }
        values
    }
}

impl Evaluate for Go {
    fn ownership(&self, p: &Position<State>) -> Option<Vec<u64>> {
        Some(self.control(p.state.world.cells()))
    }

    fn heuristic(&self, p: &Position<State>, prefix: &[usize], actions: &[usize]) -> Evaluation {
        let world = &p.state.world;
        let logits = actions
            .iter()
            .map(|&site| {
                if site == self.info.finish() {
                    return -1.5;
                }
                if !prefix.is_empty() {
                    return 0.;
                }
                let mut urgent = 0f32;
                let mut open = 0;
                for neighbor in self.info.board.adjacent(site) {
                    match world.board.group_at(neighbor) {
                        Some(group) if group.liberties.len() == 1 => {
                            urgent = urgent.max(1.0 + libm::logf(group.members.len() as f32));
                        }
                        None => open += 1,
                        _ => {}
                    }
                }
                urgent + libm::logf(open as f32 + 1.) * 0.45
            })
            .collect();
        Evaluation {
            values: self.estimate(world),
            logits,
        }
    }
}
