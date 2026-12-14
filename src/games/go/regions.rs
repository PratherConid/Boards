use super::{config::Scoring, Go, World};
use std::collections::BTreeSet;

pub struct Region {
    pub color: usize,
    pub members: Vec<usize>,
    pub border: BTreeSet<usize>,
}

pub fn regions(
    cells: &[usize],
    neighbors: &[Vec<usize>],
    include: impl Fn(usize) -> bool,
) -> Vec<Region> {
    let mut seen = vec![false; cells.len()];
    let mut result = vec![];
    for (i, &color) in cells.iter().enumerate() {
        if seen[i] || !include(color) {
            continue;
        }
        let mut members = vec![i];
        seen[i] = true;
        let mut border = BTreeSet::new();
        let mut k = 0;
        while k < members.len() {
            for &j in &neighbors[members[k]] {
                if cells[j] != color {
                    border.insert(j);
                } else if !seen[j] {
                    members.push(j);
                    seen[j] = true
                }
            }
            k += 1;
        }
        result.push(Region {
            color,
            members,
            border,
        });
    }
    result
}
impl Go {
    pub fn score(&self, world: &World) -> (Vec<f64>, Vec<usize>) {
        let cells = world.cells();
        let mut territory = vec![0; cells.len()];
        let mut points = vec![0; self.config.stones.len()];
        let rule = self.config.score_rule;
        if matches!(rule, Scoring::Stone | Scoring::Area) {
            for group in world.board.groups() {
                points[group.color - 1] += group.members.len();
            }
        }
        for r in regions(cells, &self.info.board.neighbors, |color| color == 0) {
            if let Some(&first) = r.border.first() {
                let owner = cells[first];
                if r.border.iter().all(|&i| cells[i] == owner) {
                    if rule != Scoring::Stone {
                        points[owner - 1] += r.members.len()
                    }
                    for i in r.members {
                        territory[i] = owner
                    }
                }
            }
        }
        let mut scores = self.config.komi.clone();
        if rule == Scoring::Territory {
            for (v, &captures) in scores.iter_mut().zip(&world.captures) {
                *v += captures as f64
            }
        }
        for (owners, pts) in self.config.stone_owners.iter().zip(points) {
            for &owner in owners {
                scores[owner] += pts as f64
            }
        }
        (scores, territory)
    }
}
