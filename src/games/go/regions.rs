use super::{GoCore, World};
use crate::Id;
use std::collections::BTreeSet;

#[derive(Clone, Default, serde::Serialize)]
#[cfg_attr(feature = "view-types", derive(ts_rs::TS))]
pub(super) struct ColorCount {
    pub stones: usize,
    pub territory: usize,
}

pub(crate) struct Score {
    pub seats: Vec<f64>,
    pub territory: Vec<u64>,
    pub(super) counts: Vec<ColorCount>,
}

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
impl GoCore {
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

    /// Build the owner map and count whole regions during the same traversal.
    fn territory_map(&self, cells: &[u64], mut count: impl FnMut(usize, usize)) -> Vec<u64> {
        let mut territory = vec![0; cells.len()];
        for (owner, members) in self.territory(cells) {
            count(Id::new(owner - 1).index(), members.len());
            for i in members {
                territory[i.index()] = owner;
            }
        }
        territory
    }

    /// Quantum Go can show territory for a turn still being resolved, before scoring.
    pub(crate) fn territory_owners(&self, cells: &[u64]) -> Vec<u64> {
        self.territory_map(cells, |_, _| {})
    }

    /// A region's owner depends only on its border, independently of weights.
    pub(crate) fn score(&self, world: &World) -> Score {
        let mut counts = vec![ColorCount::default(); self.rules.counts.colors];
        for group in world.board.groups() {
            counts[Id::new(group.color - 1).index()].stones += group.members.len();
        }
        let territory = self.territory_map(world.cells(), |color, size| {
            counts[color].territory += size;
        });
        let points = counts.iter().map(|c| (c.stones as f64, c.territory as f64));
        Score {
            seats: self.seat_scores(world, points),
            territory,
            counts,
        }
    }
}
