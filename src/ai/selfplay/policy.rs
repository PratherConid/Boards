//! Prune the alternatives PUCT actually compared. Play and training still
//! choose one root action, so confidence is computed only after projection.
use super::{Moments, TrainingRoot, Tree};
use crate::ai::{search::Candidates, Puct};
use crate::Result;

pub(super) struct Weight {
    pub play: u32,
    pub target: f64,
}

fn goodness(count: u32, prior: f64) -> f64 {
    f64::from(count - 1) + 2. * prior
}

fn prune(tree: &Tree, weights: &mut [Weight]) {
    let mut prefixes = Vec::new();
    let candidates = Candidates::new(tree, 0, &mut prefixes);
    let scale = tree.puct.scale(tree.visits());
    let mut best = f64::NEG_INFINITY;
    let mut leader = None;
    for (id, candidate) in candidates.iter().enumerate() {
        let Some((n, q)) = candidate.stats else {
            continue;
        };
        let rank = goodness(n, candidate.prior);
        if rank > best {
            best = rank;
            leader = Some((id, Puct::score(scale, candidate.prior, q, n)));
        }
    }
    // A short search may have spent every visit revealing more choices.
    let Some((leader, score)) = leader else {
        return;
    };
    for (id, candidate) in candidates.iter().enumerate() {
        let Some((n, q)) = candidate.stats else {
            continue;
        };
        if id != leader {
            let kept = Puct::retained_visits(scale, candidate.prior, q, n, score);
            // Each endpoint owns a disjoint set of visits. Subtracting only
            // the excess preserves the one visit that opened each prefix.
            weights[candidate.first].play -= n - kept;
        }
    }
}

impl TrainingRoot {
    pub(super) fn weights(&self, tree: &Tree) -> Result<Vec<Weight>> {
        let root = &tree.nodes[0];
        let mut weights: Vec<_> = self
            .moments
            .iter()
            .map(|stats| Weight {
                play: stats.count,
                target: 0.,
            })
            .collect();
        prune(tree, &mut weights);

        let mut actions = vec![];
        for (slot, weight) in weights.iter_mut().enumerate() {
            if weight.play == 0 {
                continue;
            }
            weight.target = f64::from(weight.play);
            let edge = &root.edges[slot];
            let child = &tree.nodes[edge.child.unwrap()];
            let stats = &self.moments[slot];
            debug_assert_eq!(stats.count, child.visits);
            actions.push(ActionStats::new(
                slot,
                edge.prior,
                child.estimate.utilities[self.actor],
                stats,
            ));
        }
        adjust_confidence(&actions, &mut weights)?;
        Ok(weights)
    }
}

struct ActionStats {
    slot: usize,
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
            prior: prior.into(),
            mean: mean.into(),
            radius: 5. * (variance / effective).sqrt(),
        }
    }

    fn lcb(&self) -> f64 {
        self.mean - self.radius
    }
}

// Estimate confidence from all observed samples. Only the training label
// gets a boost, and only actions with retained weight can receive it.
fn adjust_confidence(actions: &[ActionStats], weights: &mut [Weight]) -> Result<()> {
    let count = |c: &ActionStats| weights[c.slot].play;
    let best = actions
        .iter()
        .reduce(|a, b| {
            if goodness(count(b), b.prior) > goodness(count(a), a.prior) {
                b
            } else {
                a
            }
        })
        .ok_or("Empty policy.")?;
    let threshold = 0.15 * f64::from(count(best));
    let winner = actions
        .iter()
        .filter(|c| f64::from(count(c)) >= threshold)
        .reduce(|a, b| if b.lcb() > a.lcb() { b } else { a })
        .expect("The leading first action is eligible");
    for c in actions {
        let excess = winner.lcb() - c.lcb();
        if excess >= 0. {
            let factor = (c.radius + excess) / (c.radius + 0.2 * excess);
            let adjusted = f64::from(weights[c.slot].play) * factor * factor;
            weights[winner.slot].target = weights[winner.slot].target.max(adjusted);
        }
    }
    Ok(())
}

#[test]
fn confidence_can_boost_only_the_training_label() {
    let mut weights = [
        Weight {
            play: 4,
            target: 4.,
        },
        Weight {
            play: 3,
            target: 3.,
        },
    ];
    let actions = [
        ActionStats::new(
            0,
            0.5,
            0.,
            &Moments {
                count: 4,
                mean: 0.,
                deviations: 4.,
            },
        ),
        ActionStats::new(
            1,
            0.25,
            0.8,
            &Moments {
                count: 3,
                mean: 0.8,
                deviations: 0.,
            },
        ),
    ];
    adjust_confidence(&actions, &mut weights).unwrap();
    assert_eq!(weights.each_ref().map(|w| w.play), [4, 3]);
    assert!(weights[1].target > 4.);
}
