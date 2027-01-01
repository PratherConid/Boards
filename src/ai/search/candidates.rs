//! The alternatives competing at one decision. Only expanded prefixes need
//! scratch space. The edges at their ends are streamed in stable tree order.
use super::Tree;

#[derive(Clone, Copy)]
pub(in crate::ai) struct Prefix {
    node: usize,
    prior: f64,
    // Parent prefix and the slot by which we reached this decision.
    via: Option<(usize, usize)>,
    first: Option<usize>,
}

#[derive(Clone, Copy)]
pub(in crate::ai) struct Candidate {
    pub first: usize,
    pub prior: f64,
    /// Visits and mean utility for the actor at the starting decision.
    pub stats: Option<(u32, f64)>,
    pub(super) last: (usize, usize),
}

pub(in crate::ai) struct Candidates<'a> {
    tree: &'a Tree,
    prefixes: &'a [Prefix],
    pub(super) visited_mass: f64,
}

impl<'a> Candidates<'a> {
    pub fn new(tree: &'a Tree, start: usize, prefixes: &'a mut Vec<Prefix>) -> Self {
        let nodes = &tree.nodes;
        prefixes.clear();
        prefixes.push(Prefix {
            node: start,
            prior: 1.,
            via: None,
            first: None,
        });
        let mut visited_mass = 0.;
        let mut i = 0;
        while i < prefixes.len() {
            let prefix = prefixes[i];
            for (slot, edge) in nodes[prefix.node].edges.iter().enumerate() {
                let Some(child) = edge.child else { continue };
                let prior = prefix.prior * f64::from(edge.prior);
                if tree.puct.mode.joins(&nodes[start], &nodes[child]) {
                    prefixes.push(Prefix {
                        node: child,
                        prior,
                        via: Some((i, slot)),
                        first: prefix.first.or(Some(slot)),
                    });
                } else {
                    visited_mass += prior;
                }
            }
            i += 1;
        }
        Self {
            tree,
            prefixes,
            visited_mass,
        }
    }

    pub fn iter(&self) -> impl Iterator<Item = Candidate> + '_ {
        let nodes = &self.tree.nodes;
        let start = &nodes[self.prefixes[0].node];
        let actor = start.point().actor;
        self.prefixes.iter().enumerate().flat_map(move |(i, path)| {
            nodes[path.node]
                .edges
                .iter()
                .enumerate()
                .filter_map(move |(slot, edge)| {
                    let stats = match edge.child.map(|id| &nodes[id]) {
                        Some(child) if self.tree.puct.mode.joins(start, child) => return None,
                        Some(child) => {
                            Some((child.visits, f64::from(child.estimate.utilities[actor])))
                        }
                        None => None,
                    };
                    Some(Candidate {
                        first: path.first.unwrap_or(slot),
                        prior: path.prior * f64::from(edge.prior),
                        stats,
                        last: (i, slot),
                    })
                })
        })
    }

    pub(super) fn trace(&self, (mut i, slot): (usize, usize), slots: &mut Vec<usize>) {
        slots.push(slot);
        while let Some((parent, slot)) = self.prefixes[i].via {
            slots.push(slot);
            i = parent;
        }
    }
}
