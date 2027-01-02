//! Self-play samples and labels one root action. In either PUCT mode the
//! immediate child aggregates every visit through that action.
use super::{Moments, TrainingRoot, Tree};
use crate::{ai::Puct, Result};

#[derive(Clone, Copy, Default)]
pub(super) struct Weight {
    pub play: u32,
    pub target: f64,
}

impl TrainingRoot {
    pub(super) fn weights(&self, tree: &Tree) -> Result<Vec<Weight>> {
        let root = &tree.nodes[0];
        let mut actions = vec![];
        for (slot, edge) in root.edges.iter().enumerate() {
            let Some(index) = edge.child else { continue };
            let child = &tree.nodes[index];
            let stats = &self.moments[slot];
            debug_assert_eq!(stats.count, child.visits);
            actions.push(ActionStats::new(
                slot,
                edge.prior,
                child.estimate.utilities[self.actor],
                stats,
            ));
        }
        prune_and_adjust(&actions, root.edges.len(), tree.puct.scale(tree.visits()))
    }
}

struct ActionStats {
    slot: usize,
    visits: u32,
    prior: f64,
    mean: f64,
    radius: f64,
}

impl ActionStats {
    fn new(slot: usize, prior: f32, mean: f32, stats: &Moments) -> Self {
        // Give small samples a maximum-variance prior. Each backup has
        // unit weight and utilities are bounded by ±1.
        let n = f64::from(stats.count);
        let prior_weight = 1. / (n * n);
        let weight = n + prior_weight;
        let effective = weight * weight / (n + prior_weight * prior_weight);
        let variance = (stats.deviations / n).max(1e-8) + prior_weight / weight;
        Self {
            slot,
            visits: stats.count,
            prior: prior.into(),
            mean: mean.into(),
            radius: 5. * (variance / effective).sqrt(),
        }
    }

    fn lcb(&self) -> f64 {
        self.mean - self.radius
    }

    fn goodness(&self) -> f64 {
        f64::from(self.visits - 1) + 2. * self.prior
    }
}

fn prune_and_adjust(actions: &[ActionStats], slots: usize, scale: f64) -> Result<Vec<Weight>> {
    let best = actions
        .iter()
        .reduce(|a, b| if b.goodness() > a.goodness() { b } else { a })
        .ok_or("Empty policy.")?;
    let reference = Puct::score(scale, best.prior, best.mean, best.visits);
    let mut weights = vec![Weight::default(); slots];
    for action in actions {
        let play = if action.slot == best.slot {
            action.visits
        } else {
            Puct::retained_visits(scale, action.prior, action.mean, action.visits, reference)
        };
        weights[action.slot] = Weight {
            play,
            target: play.into(),
        };
    }

    // Confidence uses all observed samples. Only the training label can
    // receive a boost, and only for an action that survived pruning.
    let threshold = 0.15 * f64::from(best.visits);
    let winner = actions
        .iter()
        .filter(|c| f64::from(weights[c.slot].play) >= threshold)
        .reduce(|a, b| if b.lcb() > a.lcb() { b } else { a })
        .expect("The leading first action is eligible");
    for action in actions {
        let excess = winner.lcb() - action.lcb();
        if excess >= 0. && weights[action.slot].play > 0 {
            let factor = (action.radius + excess) / (action.radius + 0.2 * excess);
            let adjusted = f64::from(weights[action.slot].play) * factor * factor;
            weights[winner.slot].target = weights[winner.slot].target.max(adjusted);
        }
    }
    Ok(weights)
}

#[test]
fn confidence_can_boost_only_the_training_label() {
    let stats = |count, mean, deviations| Moments {
        count,
        mean,
        deviations,
    };
    let actions = [
        ActionStats::new(0, 0.5, 0., &stats(4, 0., 4.)),
        ActionStats::new(1, 0.25, 0.8, &stats(3, 0.8, 0.)),
        ActionStats::new(2, 0.125, -1., &stats(1, -1., 0.)),
    ];
    let weights = prune_and_adjust(&actions, 4, 5.).unwrap();
    assert_eq!([weights[0].play, weights[1].play], [4, 3]);
    assert!(weights[1].target > 4.);
    // The pruned action and the unvisited action both stay at zero.
    assert!(weights[2..].iter().all(|w| w.play == 0 && w.target == 0.));
}
