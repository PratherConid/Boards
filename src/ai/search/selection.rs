//! A bandit compares immediate actions or the ends of same-actor paths.
//! Both modes use the same statistics and keep one tree edge per action.
use super::{Rollouts, RootPolicy, Tree};
use crate::frontier::Frontier;

#[derive(Clone, Copy)]
struct Prefix {
    node: usize,
    prior: f64,
    // Parent prefix and the slot by which we reached this decision.
    via: Option<(usize, usize)>,
    first: Option<usize>,
}

#[derive(Default)]
pub(super) struct Selection {
    prefixes: Vec<Prefix>,
    slots: Vec<usize>,
}

impl Selection {
    /// Emit the winning path in play order. In sequential mode it always
    /// consists of just one edge.
    pub(super) fn select(
        &mut self,
        tree: &Tree,
        start: usize,
        rollouts: &mut Rollouts<'_, impl RootPolicy>,
    ) -> impl Iterator<Item = usize> + '_ {
        self.slots.clear();
        match &tree.nodes[start].frontier {
            Frontier::Decision(point, own) => {
                self.choose(tree, start, point.actor, f64::from(*own), rollouts);
            }
            Frontier::Chance(table) => {
                self.slots.push(if table.ids().len() == 1 {
                    0
                } else {
                    table.draw(rollouts.rng)
                });
            }
            Frontier::Terminal { .. } => unreachable!(),
        }
        self.slots.iter().rev().copied()
    }

    fn choose(
        &mut self,
        tree: &Tree,
        start: usize,
        actor: usize,
        own: f64,
        rollouts: &mut Rollouts<'_, impl RootPolicy>,
    ) {
        let nodes = &tree.nodes;
        let forced = if start == 0 {
            rollouts.root.forced_slot(nodes, rollouts.rng)
        } else {
            None
        };
        let mass = self.collect(tree, start);
        let node = &nodes[start];
        // Count each simulation once, including those spent opening prefixes.
        // Every interior decision has one initial leaf visit. A root has none.
        let visits = node.visits - u32::from(start != 0);
        let mut mean = f64::from(node.estimate.utilities[actor]);
        if start == 0 {
            mean += (own - mean) / (f64::from(visits) + 1.);
        }
        let fpu = tree
            .puct
            .first_play(own, mean, mass, start == 0 && rollouts.root.use_root_fpu());
        let scale = tree.puct.scale(visits);
        let mut best = f64::NEG_INFINITY;
        let mut chosen = (0, 0);
        let mut ties = 0;
        for (i, path) in self.prefixes.iter().enumerate() {
            for (slot, edge) in nodes[path.node].edges.iter().enumerate() {
                if forced.is_some_and(|first| path.first.unwrap_or(slot) != first) {
                    continue;
                }
                let (q, n) = match edge.child.map(|j| &nodes[j]) {
                    Some(child) if tree.puct.mode.joins(node, child) => continue,
                    Some(child) => (f64::from(child.estimate.utilities[actor]), child.visits),
                    None => (fpu, 0),
                };
                let prior = path.prior * f64::from(edge.prior);
                let score = q + scale * prior / (1. + f64::from(n));
                if score > best {
                    best = score;
                    chosen = (i, slot);
                    ties = 1;
                } else if score == best {
                    ties += 1;
                    if rollouts.rng.index(ties) == 0 {
                        chosen = (i, slot);
                    }
                }
            }
        }
        debug_assert!(ties > 0);
        let (mut i, slot) = chosen;
        self.slots.push(slot);
        while let Some((parent, slot)) = self.prefixes[i].via {
            self.slots.push(slot);
            i = parent;
        }
    }

    /// Splitting a prefix distributes its prior among its children. Only
    /// visited arms still competing in this bandit contribute to FPU mass.
    fn collect(&mut self, tree: &Tree, start: usize) -> f64 {
        let nodes = &tree.nodes;
        self.prefixes.clear();
        self.prefixes.push(Prefix {
            node: start,
            prior: 1.,
            via: None,
            first: None,
        });
        let mut mass = 0.;
        let mut i = 0;
        while i < self.prefixes.len() {
            let prefix = self.prefixes[i];
            for (slot, edge) in nodes[prefix.node].edges.iter().enumerate() {
                let Some(child) = edge.child else { continue };
                let prior = prefix.prior * f64::from(edge.prior);
                if tree.puct.mode.joins(&nodes[start], &nodes[child]) {
                    self.prefixes.push(Prefix {
                        node: child,
                        prior,
                        via: Some((i, slot)),
                        first: prefix.first.or(Some(slot)),
                    });
                } else {
                    mass += prior;
                }
            }
            i += 1;
        }
        mass
    }
}
