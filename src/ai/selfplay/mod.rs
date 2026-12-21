//! Training-time search is local to one decision. Interactive analysis and
//! paired matches retain clean subtrees and use the ordinary root policy.
mod noise;
mod policy;
mod sampling;
mod settings;
#[cfg(test)]
mod tests;

pub use policy::{Evidence, Weights};
pub use settings::Exploration;

use super::{
    policy::Policy,
    search::RootPolicy,
    tree::{Branch, Node},
    Search,
};
use crate::{game::Sampler, moves::Choice, Id, Result};
use policy::Estimate;

pub struct Play {
    pub choice: Choice,
    pub sampled: Vec<(Vec<Id>, u32)>,
    pub evidence: Evidence,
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
    full: bool,
    forced: f64,
    temperature: f64,
    // These are the root actor's statistics even for a Finish leading
    // to a different actor, a chance node or a terminal position.
    moments: Vec<Moments>,
}

impl TrainingRoot {
    pub fn start(
        tree: &mut Search,
        settings: &Exploration,
        full: bool,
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
        if full {
            noise::prepare(&mut root.edges, prior_temp, settings, rng);
        }
        Self {
            actor,
            full,
            temperature,
            forced: if full { settings.forced_playouts } else { 0. },
            moments: vec![Moments::default(); root.edges.len()],
        }
    }

    pub fn finish(
        self,
        tree: &Search,
        policy: &Policy,
        finish: usize,
        rng: &mut Sampler,
    ) -> Result<Play> {
        let root = &tree.nodes[0];
        let mut counts = Vec::with_capacity(root.edges.len());
        let mut estimates = Vec::new();
        for (edge, stats) in root.edges.iter().zip(self.moments) {
            counts.push((Id::from(edge.action), stats.count));
            if let Some(child) = edge.child {
                debug_assert_eq!(stats.count, tree.nodes[child].visits);
                estimates.push(Estimate {
                    prior: edge.prior,
                    mean: tree.nodes[child].estimate.utilities[self.actor],
                    variance: (stats.deviations / f64::from(stats.count)) as f32,
                });
            }
        }
        let evidence = Evidence {
            scale: root.exploration_scale(policy),
            estimates,
        };
        let weights = evidence.weights(&counts)?;
        let (choice, sampled) =
            sampling::choose(tree, finish, &counts, &weights, self.temperature, rng)?;
        Ok(Play {
            choice,
            sampled,
            evidence,
        })
    }
}

impl RootPolicy for TrainingRoot {
    fn select(&self, nodes: &[Node], rng: &mut Sampler, policy: &Policy) -> usize {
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
        let mut root_policy = *policy;
        if self.full {
            root_policy.urgency = 0.;
        }
        root.select(nodes, rng, &root_policy)
    }

    fn observe(&mut self, slot: usize, values: &[f32]) {
        self.moments[slot].add(f64::from(values[self.actor]));
    }
}
