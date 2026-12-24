use super::{scorer::Scorer, Estimate, Evaluate, Utility};
use crate::{
    game::{Position, Sampler, Status},
    moves::Choice,
    sampling::ChanceTable,
    Result,
};

pub enum Branch {
    Decision {
        sparse: bool,
        // Sum of squared deviations from the actor's running mean.
        // Present only when the evaluator opts into adaptive exploration.
        deviations: Option<f32>,
        actor: usize,
        complete: Option<Choice>,
    },
    Automatic(Choice),
    Chance(ChanceTable),
    Terminal {
        winner: Option<usize>,
    },
}

pub struct Edge {
    /// An action ID at a decision or a local outcome index at chance.
    pub action: usize,
    pub prior: f32,
    pub child: Option<usize>,
}

/// Match the children of a compacted node to the rules' full action order.
/// Search restores child links, while self-play restores policy entries
/// without recomputing priors. Unvisited actions keep their initial value.
pub(super) fn restore_children<T>(
    edges: &[Edge],
    mut legal: impl Iterator<Item = (usize, T)>,
    mut assign: impl FnMut(T, usize),
) -> Result<()> {
    for edge in edges {
        let Some(child) = edge.child else { continue };
        let (_, slot) = legal
            .find(|(action, _)| *action == edge.action)
            .ok_or("Legal action ordering changed during a search.")?;
        assign(slot, child);
    }
    Ok(())
}

pub struct Node {
    pub branch: Branch,
    pub edges: Vec<Edge>,
    pub visits: u32,
    pub estimate: Estimate,
}

impl Node {
    pub async fn expand<G: Evaluate>(
        game: &G,
        position: &Position<G::State>,
        draft: &[usize],
        evaluator: &mut Scorer<G>,
    ) -> Result<Self> {
        let neutral = || {
            let values = G::Utility::neutral(game.info().seats.len());
            evaluator
                .utility
                .project(game, position, super::Forecast::outcomes(values))
        };
        let mut node = Self {
            branch: Branch::Terminal { winner: None },
            edges: vec![],
            visits: 0,
            estimate: Estimate::default(),
        };
        let actor = match game.status(position) {
            Status::Terminal { result } => {
                if let [winner] = result.winners.as_slice() {
                    node.branch = Branch::Terminal {
                        winner: Some(winner.index()),
                    };
                }
                node.estimate = evaluator.utility.terminal(game, position, result);
                return Ok(node);
            }
            Status::Forced { choice, .. } => {
                node.estimate = neutral()?;
                node.branch = Branch::Automatic(choice);
                node.edges.push(Edge {
                    action: 0,
                    prior: 1.,
                    child: None,
                });
                return Ok(node);
            }
            Status::Chance { outcomes } => {
                node.estimate = neutral()?;
                let table = ChanceTable::new(outcomes)?;
                // Chance uses the rules' exact weights, never PUCT priors.
                node.edges = (0..table.ids().len())
                    .map(|action| Edge {
                        action,
                        prior: 0.,
                        child: None,
                    })
                    .collect();
                node.branch = Branch::Chance(table);
                return Ok(node);
            }
            Status::Decision { actor } => actor.index(),
        };
        let (actions, complete) = game.inspect(position, draft).into_actions(game.info());
        if actions.is_empty() {
            return Err("No legal continuation of this draft.".into());
        }
        node.branch = Branch::Decision {
            sparse: false,
            deviations: (actions.len() > 1 && evaluator.policy.adaptive).then_some(0.),
            actor,
            complete,
        };
        if actions.len() == 1 {
            node.estimate = neutral()?;
            node.edges.push(Edge {
                action: actions[0],
                prior: 1.,
                child: None,
            });
        } else {
            let evaluation = evaluator.predict(game, position, draft, &actions).await?;
            node.estimate = evaluator
                .utility
                .project(game, position, evaluation.forecast)?;
            node.edges = actions
                .into_iter()
                .zip(evaluation.logits)
                .map(|(action, prior)| Edge {
                    action,
                    prior,
                    child: None,
                })
                .collect();
        }
        Ok(node)
    }

    /// Between batches retain every visited edge. Unvisited actions and
    /// their priors can be regenerated on demand from the exact position.
    pub fn compact(&mut self) {
        if let Branch::Decision { sparse, .. } = &mut self.branch {
            if !*sparse && self.edges.len() * std::mem::size_of::<Edge>() > 1024 {
                self.edges.retain(|edge| edge.child.is_some());
                self.edges.shrink_to_fit();
                *sparse = true;
            }
        }
    }

    pub async fn materialize<G: Evaluate>(
        &mut self,
        game: &G,
        position: &Position<G::State>,
        draft: &[usize],
        evaluator: &mut Scorer<G>,
    ) -> Result<()> {
        if let Branch::Decision { sparse, .. } = &mut self.branch {
            if !*sparse {
                return Ok(());
            }
            let mut expanded = Self::expand(game, position, draft, evaluator).await?;
            restore_children(
                &self.edges,
                expanded.edges.iter_mut().map(|edge| (edge.action, edge)),
                |edge, child| edge.child = Some(child),
            )?;
            self.edges = expanded.edges;
            // Only the legal list was compacted. Keep the running variance.
            *sparse = false;
        }
        Ok(())
    }

    pub fn record(&mut self, sample: &Estimate) {
        self.visits += 1;
        if let Branch::Decision {
            actor,
            deviations: Some(sum),
            ..
        } = &mut self.branch
        {
            let delta = sample.utilities[*actor] - self.estimate.utilities[*actor];
            *sum += delta * delta * ((self.visits - 1) as f32 / self.visits as f32);
        }
        self.estimate.update(sample, self.visits);
    }

    pub fn exploration_scale(&self, policy: &super::policy::Policy) -> f32 {
        let Branch::Decision { deviations, .. } = self.branch else {
            unreachable!()
        };
        policy.scale(self.visits, deviations)
    }

    pub fn select(
        &self,
        nodes: &[Self],
        rng: &mut Sampler,
        policy: &super::policy::Policy,
    ) -> usize {
        if self.edges.len() == 1 {
            return 0;
        }
        let actor = match &self.branch {
            Branch::Decision { actor, .. } => *actor,
            Branch::Chance(table) => return table.draw(rng),
            Branch::Terminal { .. } | Branch::Automatic(_) => unreachable!(),
        };
        // First play urgency decreases with the prior mass already explored.
        // Values are always from the acting seat, even on consecutive turns.
        let mass: f32 = self
            .edges
            .iter()
            .filter(|e| e.child.is_some())
            .map(|e| e.prior)
            .sum();
        let fpu = self.estimate.utilities[actor] - policy.urgency * mass.sqrt();
        let scale = self.exploration_scale(policy);
        let mut best = f32::NEG_INFINITY;
        let mut chosen = 0;
        let mut ties = 0;
        for (i, edge) in self.edges.iter().enumerate() {
            let (q, n) = match edge.child {
                Some(child) => (nodes[child].estimate.utilities[actor], nodes[child].visits),
                None => (fpu, 0),
            };
            let score = q + scale * edge.prior / (1. + n as f32);
            if score > best {
                best = score;
                chosen = i;
                ties = 1;
            } else if score == best {
                ties += 1;
                if rng.index(ties) == 0 {
                    chosen = i;
                }
            }
        }
        chosen
    }
}
