//! Explore, choose and label a single non-forced action.
mod noise;
mod policy;
mod settings;
#[cfg(test)]
mod tests;

pub use settings::Exploration;

use super::{
    search::{draw, RootPolicy},
    tree::{Branch, Node},
    Puct, Tree,
};
use crate::{game::Sampler, Result};

pub struct Play {
    pub action: usize,
    pub policy: Box<[f32]>,
    pub policy_surprise: f64,
    pub prediction: Vec<f32>,
}

/// One entry of KL(target || prediction), in nats.
pub fn kl_term(target: f64, prediction: f32) -> f64 {
    if target > 0. {
        target * (target / f64::from(prediction).max(1e-100)).ln()
    } else {
        0.
    }
}

#[derive(Clone, Default)]
struct Moments {
    count: u32,
    mean: f64,
    deviations: f64,
}

impl Moments {
    fn add(&mut self, value: f64) {
        self.count += 1;
        let delta = value - self.mean;
        self.mean += delta / f64::from(self.count);
        self.deviations += delta * (value - self.mean);
    }
}

pub struct TrainingRoot {
    actor: usize,
    explore: bool,
    forced: f64,
    temperature: f64,
    prediction: Vec<f32>,
    // These are the root actor's statistics even for a Finish leading
    // to a different actor, a chance node or a terminal position.
    moments: Vec<Moments>,
}

impl TrainingRoot {
    pub fn start(
        tree: &mut Tree,
        settings: &Exploration,
        explore: bool,
        ply: usize,
        sites: usize,
        rng: &mut Sampler,
    ) -> Self {
        let root = &mut tree.nodes[0];
        debug_assert_eq!(root.visits, 0);
        let Branch::Decision { actor, .. } = root.branch else {
            unreachable!()
        };
        let (prior_temp, temperature) = settings.temperatures(ply, sites);
        if explore {
            noise::prepare(&mut root.edges, prior_temp, settings, rng);
        }
        Self {
            actor,
            explore,
            temperature,
            forced: if explore {
                settings.forced_playouts
            } else {
                0.
            },
            prediction: root.estimate.pairwise_ahead.clone(),
            moments: vec![Moments::default(); root.edges.len()],
        }
    }

    pub fn finish(self, tree: &Tree, rng: &mut Sampler) -> Result<Play> {
        let weights = self.weights(tree)?;
        let edges = &tree.nodes[0].edges;
        let visits = weights
            .iter()
            .map(|w| f64::from(w.play))
            .collect::<Vec<_>>();
        let action = edges[draw(&visits, self.temperature, rng)?].action;
        let total = weights.iter().map(|w| w.target).sum::<f64>();
        let mut policy_surprise = 0.;
        let policy = weights
            .iter()
            .zip(edges)
            .map(|(w, edge)| {
                let p = w.target / total;
                policy_surprise += kl_term(p, edge.prior);
                p as f32
            })
            .collect();
        Ok(Play {
            action,
            policy,
            policy_surprise: policy_surprise.max(0.),
            prediction: self.prediction,
        })
    }
}

impl RootPolicy for TrainingRoot {
    fn select(&self, nodes: &[Node], rng: &mut Sampler, puct: &Puct) -> usize {
        let root = &nodes[0];
        if self.forced > 0. {
            // Like KataGo, use PUCT for the first visit. Forcing *all*
            // positive priors would exhaust a small search on a large board.
            let total = self.forced * f64::from(root.visits);
            let mut chosen = None;
            let mut ties = 0;
            for (slot, edge) in root.edges.iter().enumerate() {
                let Some(child) = edge.child else { continue };
                let n = f64::from(nodes[child].visits);
                if n * n < f64::from(edge.prior) * total {
                    ties += 1;
                    if ties == 1 || rng.index(ties) == 0 {
                        chosen = Some(slot);
                    }
                }
            }
            if let Some(slot) = chosen {
                return slot;
            }
        }
        // Unweighted cheap searches use the same FPU reduction as interior nodes.
        root.select(nodes, rng, puct, self.explore)
    }

    fn observe(&mut self, slot: usize, values: &[f32]) {
        self.moments[slot].add(f64::from(values[self.actor]));
    }
}
