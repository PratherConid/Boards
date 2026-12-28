//! Training-time search is local to one decision. Interactive analysis and
//! paired matches retain clean subtrees and use the ordinary root policy.
mod noise;
mod policy;
mod sampling;
mod settings;
mod targets;
#[cfg(test)]
mod tests;

pub use settings::Exploration;
pub use targets::{kl_term, PolicyTargets};

use super::{
    search::RootPolicy,
    tree::{Branch, Node},
    Puct, Search,
};
use crate::{
    game::{Game, Position, Sampler},
    moves::Choice,
    Result,
};

pub struct Play {
    pub choice: Choice,
    pub policies: PolicyTargets,
    pub policy_surprise: f64,
    pub prediction: Vec<f32>,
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
        tree: &mut Search,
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
            prediction: vec![],
            moments: vec![Moments::default(); root.edges.len()],
        }
    }

    pub fn finish<G: Game>(
        self,
        tree: &Search,
        game: &G,
        position: &Position<G::State>,
        rng: &mut Sampler,
    ) -> Result<Play> {
        let weights = self.weights(tree)?;
        let choice = sampling::choose(tree, game.info().finish(), &weights, self.temperature, rng)?;
        let (policies, policy_surprise) =
            targets::finalize(tree, &weights, &choice, game, position)?;
        Ok(Play {
            choice,
            policies,
            policy_surprise,
            prediction: self.prediction,
        })
    }
}

impl RootPolicy for TrainingRoot {
    fn initial_prediction(&mut self, node: &Node) {
        self.prediction.clone_from(&node.estimate.pairwise_ahead);
    }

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
