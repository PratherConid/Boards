//! Finalize the root policy while the search tree is available. The lower
//! confidence bound changes the training label only, never the played move.
use super::{Moments, Search, TrainingRoot};
use crate::Result;

struct Child {
    slot: usize,
    count: u32,
    prior: f64,
    mean: f64,
    radius: f64,
}

impl Child {
    fn new(slot: usize, prior: f32, mean: f32, stats: &Moments) -> Self {
        // Goes and KataGo give small samples a max-variance prior. Each
        // Boards backup has unit weight and utilities are bounded by ±1.
        let n = f64::from(stats.count);
        let prior_weight = 1. / (n * n);
        let weight = n + prior_weight;
        let effective = weight * weight / (n + prior_weight * prior_weight);
        let variance = (stats.deviations / n).max(1e-8) + prior_weight / weight;
        Self {
            slot,
            count: stats.count,
            prior: prior.into(),
            mean: mean.into(),
            radius: 5. * (variance / effective).sqrt(),
        }
    }

    fn lcb(&self) -> f64 {
        self.mean - self.radius
    }

    fn goodness(&self) -> f64 {
        f64::from(self.count - 1) + 2. * self.prior
    }
}

#[derive(Clone, Copy, Default)]
pub(super) struct Weight {
    pub play: u32,
    pub target: f64,
}

impl TrainingRoot {
    pub(super) fn weights(&self, tree: &Search) -> Result<Vec<Weight>> {
        let root = &tree.nodes[0];
        let mut children = vec![];
        for (slot, (edge, stats)) in root.edges.iter().zip(&self.moments).enumerate() {
            if let Some(index) = edge.child {
                let child = &tree.nodes[index];
                debug_assert_eq!(stats.count, child.visits);
                children.push(Child::new(
                    slot,
                    edge.prior,
                    child.estimate.utilities[self.actor],
                    stats,
                ));
            }
        }
        // A self-play root starts empty. Every visit goes to one child.
        adjust(
            &children,
            root.edges.len(),
            tree.puct.scale(root.visits),
            self.full,
        )
    }
}

fn adjust(children: &[Child], actions: usize, scale: f64, full: bool) -> Result<Vec<Weight>> {
    let best = children
        .iter()
        .reduce(|a, b| if b.goodness() > a.goodness() { b } else { a })
        .ok_or("Empty policy.")?;
    let score = best.mean + scale * best.prior / (1. + f64::from(best.count));
    let mut weights = vec![Weight::default(); actions];
    for c in children {
        // Invert Q + scale * P / (1 + n) at the leader's final score.
        let gap = score - c.mean;
        let kept = if c.slot == best.slot || gap <= 0. {
            c.count
        } else {
            (scale * c.prior / gap - 1.)
                .clamp(0., f64::from(c.count))
                .ceil() as u32
        };
        weights[c.slot] = Weight {
            play: kept,
            target: kept.into(),
        };
    }
    if !full {
        return Ok(weights);
    }

    // LCB raises at most one well-supported action. A pruned action stays zero.
    let threshold = 0.15 * f64::from(best.count);
    let winner = children
        .iter()
        .filter(|c| weights[c.slot].target >= threshold)
        .reduce(|a, b| if b.lcb() > a.lcb() { b } else { a })
        .expect("The unpruned leader is eligible");
    for c in children {
        let excess = winner.lcb() - c.lcb();
        if excess >= 0. && weights[c.slot].play > 0 {
            let factor = (c.radius + excess) / (c.radius + 0.2 * excess);
            let adjusted = f64::from(weights[c.slot].play) * factor * factor;
            weights[winner.slot].target = weights[winner.slot].target.max(adjusted);
        }
    }
    Ok(weights)
}

#[test]
fn root_weights_invert_puct_and_boost_only_the_training_label() {
    let stats = |count, deviations| Moments {
        count,
        mean: 0.,
        deviations,
    };
    let mut children = [
        Child::new(0, 0.5, 0., &stats(4, 0.)),
        Child::new(1, 0.25, 0., &stats(3, 0.)),
        Child::new(2, 0.125, -1., &stats(1, 0.)),
    ];
    // Leader score 0.5 retains ceil(5*0.25/0.5 - 1) = 2 visits on action 1.
    let w = adjust(&children, 4, 5., true).unwrap();
    assert_eq!(
        w.iter().map(|w| (w.play, w.target)).collect::<Vec<_>>(),
        [(4, 4.), (2, 2.), (0, 0.), (0, 0.)]
    );

    children[0] = Child::new(0, 0.5, 0., &stats(4, 4.));
    children[1].mean = 0.8;
    let w = adjust(&children, 4, 5., true).unwrap();
    assert_eq!(w[0].play, 4);
    assert_eq!(w[1].play, 3);
    assert!(w[1].target > 4.);
    assert!(w[2..].iter().all(|w| w.play == 0 && w.target == 0.));
}
