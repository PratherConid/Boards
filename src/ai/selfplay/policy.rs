//! Derive both play weights and training targets from the final root statistics.
//! No need to guess which forced visits ordinary PUCT would have made anyway.
use crate::{Id, Result};
use serde::{Deserialize, Serialize};

/// Only visited actions, in the order of the legal mask. The mean and
/// population variance refer to the root actor, even after a change of turn.
#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Evidence {
    pub scale: f32,
    pub estimates: Vec<Estimate>,
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Estimate {
    pub prior: f32,
    pub mean: f32,
    pub variance: f32,
}

struct Child {
    slot: usize,
    count: u32,
    prior: f64,
    mean: f64,
    radius: f64,
}

impl Child {
    fn new(slot: usize, count: u32, e: &Estimate) -> Result<Self> {
        if !(0.0..=1.).contains(&e.prior)
            || !(-1.0..=1.).contains(&e.mean)
            || !(0.0..=1.).contains(&e.variance)
            || (count == 1 && e.variance != 0.)
        {
            return Err("Invalid root estimate.".into());
        }
        // Goes and KataGo give small samples a max-variance prior. Each
        // Boards backup has unit weight and utilities are bounded by ±1.
        let n = f64::from(count);
        let prior_weight = 1. / (n * n);
        let weight = n + prior_weight;
        let effective = weight * weight / (n + prior_weight * prior_weight);
        let variance = f64::from(e.variance).max(1e-8) + prior_weight / weight;
        Ok(Self {
            slot,
            count,
            prior: e.prior.into(),
            mean: e.mean.into(),
            radius: 5. * (variance / effective).sqrt(),
        })
    }

    fn lcb(&self) -> f64 {
        self.mean - self.radius
    }

    fn goodness(&self) -> f64 {
        f64::from(self.count - 1) + 2. * self.prior
    }
}

/// The pair is (retained visits, weight after the lower-confidence-bound
/// adjustment). Only the first component influences move sampling.
pub type Weights = Vec<(u32, f64)>;

impl Evidence {
    pub fn weights(&self, policy: &[(Id, u32)]) -> Result<Weights> {
        let mut stats = self.estimates.iter();
        let mut children = Vec::with_capacity(self.estimates.len());
        for (slot, &(_, count)) in policy.iter().enumerate() {
            if count > 0 {
                let e = stats.next().ok_or("Missing root estimate.")?;
                children.push(Child::new(slot, count, e)?);
            }
        }
        if !self.scale.is_finite()
            || self.scale < 0.
            || stats.next().is_some()
            || children.iter().map(|c| c.prior).sum::<f64>() > 1.00001
        {
            return Err("Invalid root evidence.".into());
        }
        let best = children
            .iter()
            .reduce(|a, b| if b.goodness() > a.goodness() { b } else { a })
            .ok_or("Empty policy.")?;
        let scale = f64::from(self.scale);
        let score = best.mean + scale * best.prior / (1. + f64::from(best.count));
        let mut weights = vec![(0, 0.); policy.len()];
        for c in &children {
            // Invert Q + scale * P / (1 + n) at the leader's final score.
            let gap = score - c.mean;
            let kept = if c.slot == best.slot || gap <= 0. {
                c.count
            } else {
                (scale * c.prior / gap - 1.)
                    .clamp(0., f64::from(c.count))
                    .ceil() as u32
            };
            weights[c.slot] = (kept, f64::from(kept));
        }

        // LCB can raise one well-supported alternative for training. It
        // never restores a pruned action or changes the played distribution.
        let threshold = 0.15 * f64::from(best.count);
        let winner = children
            .iter()
            .filter(|c| weights[c.slot].1 >= threshold)
            .reduce(|a, b| if b.lcb() > a.lcb() { b } else { a })
            .expect("The unpruned leader is eligible");
        for c in &children {
            let excess = winner.lcb() - c.lcb();
            if excess > 0. && weights[c.slot].0 > 0 {
                let factor = (c.radius + excess) / (c.radius + 0.2 * excess);
                let adjusted = f64::from(weights[c.slot].0) * factor * factor;
                weights[winner.slot].1 = weights[winner.slot].1.max(adjusted);
            }
        }
        Ok(weights)
    }
}
