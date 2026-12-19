use super::{config::Scoring, Go, World};
use crate::Id;
use std::collections::BTreeSet;

pub struct Region {
    pub color: u64,
    pub members: Vec<Id>,
    pub border: BTreeSet<Id>,
}

pub fn regions(cells: &[u64], neighbors: &[Vec<Id>], include: impl Fn(u64) -> bool) -> Vec<Region> {
    let mut seen = vec![false; cells.len()];
    let mut result = vec![];
    for (i, &color) in cells.iter().enumerate() {
        if seen[i] || !include(color) {
            continue;
        }
        let mut members = vec![Id::from(i)];
        seen[i] = true;
        let mut border = BTreeSet::new();
        let mut k = 0;
        while k < members.len() {
            for &j in &neighbors[members[k].index()] {
                if cells[j.index()] != color {
                    border.insert(j);
                } else if !seen[j.index()] {
                    members.push(j);
                    seen[j.index()] = true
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
    pub(super) fn territory<'a>(
        &self,
        cells: &'a [u64],
    ) -> impl Iterator<Item = (u64, Vec<Id>)> + 'a {
        regions(cells, &self.info.board.neighbors, |color| color == 0)
            .into_iter()
            .filter_map(move |r| {
                let owner = cells[r.border.first()?.index()];
                r.border
                    .iter()
                    .all(|&i| cells[i.index()] == owner)
                    .then_some((owner, r.members))
            })
    }

    pub fn score(&self, world: &World) -> (Vec<f64>, Vec<u64>) {
        let cells = world.cells();
        let mut territory = vec![0; cells.len()];
        let mut points = vec![0; self.config.stones.len()];
        let rule = self.config.score_rule;
        if matches!(rule, Scoring::Stone | Scoring::Area) {
            for group in world.board.groups() {
                points[Id::new(group.color - 1).index()] += group.members.len();
            }
        }
        for (owner, members) in self.territory(cells) {
            if rule != Scoring::Stone {
                points[Id::new(owner - 1).index()] += members.len()
            }
            for i in members {
                territory[i.index()] = owner
            }
        }
        let scores = self.seat_scores(world, points.into_iter().map(|n| n as f64));
        (scores, territory)
    }

    /// Apply the same ownership, komi and prisoner rules to exact or estimated
    /// points per stone color. A color can score for several seats or none.
    pub(super) fn seat_scores(
        &self,
        world: &World,
        points: impl IntoIterator<Item = f64>,
    ) -> Vec<f64> {
        let mut scores = self.config.komi.clone();
        if self.config.score_rule == Scoring::Territory {
            for (v, &captures) in scores.iter_mut().zip(&world.captures) {
                *v += captures as f64
            }
        }
        for (owners, pts) in self.config.stone_owners.iter().zip(points) {
            for &owner in owners {
                scores[Id::new(owner).index()] += pts
            }
        }
        scores
    }
}
