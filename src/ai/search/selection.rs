//! A bandit compares immediate actions or the ends of same-actor paths.
//! Both modes use the same statistics and keep one tree edge per action.
use super::{
    candidates::{Candidates, Prefix},
    Puct, Rollouts, RootPolicy, Tree,
};
use crate::frontier::Frontier;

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
        let candidates = Candidates::new(tree, start, &mut self.prefixes);
        let node = &nodes[start];
        // Count each simulation once, including those spent opening prefixes.
        // Every interior decision has one initial leaf visit. A root has none.
        let visits = node.visits - u32::from(start != 0);
        let mut mean = f64::from(node.estimate.utilities[actor]);
        if start == 0 {
            mean += (own - mean) / (f64::from(visits) + 1.);
        }
        let fpu = tree.puct.first_play(
            own,
            mean,
            candidates.visited_mass,
            start == 0 && rollouts.root.use_root_fpu(),
        );
        let scale = tree.puct.scale(visits);
        let mut best = f64::NEG_INFINITY;
        let mut chosen = (0, 0);
        let mut ties = 0;
        for candidate in candidates.iter() {
            if forced.is_some_and(|first| candidate.first != first) {
                continue;
            }
            let (n, q) = candidate.stats.unwrap_or((0, fpu));
            let score = Puct::score(scale, candidate.prior, q, n);
            if score > best {
                best = score;
                chosen = candidate.last;
                ties = 1;
            } else if score == best {
                ties += 1;
                if rollouts.rng.index(ties) == 0 {
                    chosen = candidate.last;
                }
            }
        }
        debug_assert!(ties > 0);
        candidates.trace(chosen, &mut self.slots);
    }
}
