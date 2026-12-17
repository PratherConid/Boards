use super::{evaluation::utilities, scorer::Scorer, Evaluate};
use crate::{
    game::{Position, Sampler},
    moves::Choice,
    sampling::ChanceTable,
    Result,
};

pub enum Branch {
    Decision {
        sparse: bool,
        // Sum of squared deviations from the actor's running mean.
        // Only the neural evaluator has been tuned for this adjustment.
        deviations: Option<f32>,
        actor: usize,
        complete: Option<Choice>,
    },
    Automatic(Choice),
    Chance(ChanceTable),
    Terminal,
}

pub struct Edge {
    /// An action ID at a decision or a local outcome index at chance.
    pub action: usize,
    pub prior: f32,
    pub child: Option<usize>,
}

pub struct Node {
    pub branch: Branch,
    pub edges: Vec<Edge>,
    pub visits: u32,
    pub values: Vec<f32>,
}

impl Node {
    pub async fn expand<G: Evaluate>(
        game: &G,
        position: &Position<G::State>,
        draft: &[usize],
        evaluator: &mut Scorer<G>,
    ) -> Result<Self> {
        let seats = game.info().seats.len();
        let mut node = Self {
            branch: Branch::Terminal,
            edges: vec![],
            visits: 0,
            values: vec![0.; seats],
        };
        if let Some(result) = &position.result {
            node.values = utilities(result, seats);
            return Ok(node);
        }
        if draft.is_empty() {
            if let Some(forced) = game.forced(position) {
                node.branch = Branch::Automatic(game.validate(position, &forced)?);
                node.edges.push(Edge {
                    action: 0,
                    prior: 1.,
                    child: None,
                });
                return Ok(node);
            }
            let outcomes = game.outcomes(position);
            if !outcomes.is_empty() {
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
        }

        let actor = game.actor(position).ok_or("No acting seat.")?.index();
        let choices = game.inspect(position, draft);
        let mut actions = choices.next;
        if choices.complete.is_some() {
            actions.push(game.info().finish());
        }
        if actions.is_empty() {
            return Err("No legal continuation of this draft.".into());
        }
        node.branch = Branch::Decision {
            sparse: false,
            deviations: (actions.len() > 1 && evaluator.adaptive_exploration()).then_some(0.),
            actor,
            complete: choices.complete,
        };
        if actions.len() == 1 {
            node.edges.push(Edge {
                action: actions[0],
                prior: 1.,
                child: None,
            });
        } else {
            let evaluation = evaluator.predict(game, position, draft, &actions).await?;
            node.values = evaluation.values;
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
            let mut visited = self.edges.iter().peekable();
            // Rules return their legal actions in a stable order.
            for edge in &mut expanded.edges {
                if let Some(saved) = visited.next_if(|old| old.action == edge.action) {
                    edge.child = saved.child;
                }
            }
            if visited.next().is_some() {
                return Err("Legal action ordering changed during a search.".into());
            }
            self.edges = expanded.edges;
            // Only the legal list was compacted. Keep the running variance.
            *sparse = false;
        }
        Ok(())
    }

    pub fn record(&mut self, values: &[f32]) {
        self.visits += 1;
        if let Branch::Decision {
            actor,
            deviations: Some(sum),
            ..
        } = &mut self.branch
        {
            let delta = values[*actor] - self.values[*actor];
            *sum += delta * delta * ((self.visits - 1) as f32 / self.visits as f32);
        }
        for (mean, value) in self.values.iter_mut().zip(values) {
            *mean += (value - *mean) / self.visits as f32;
        }
    }

    pub fn underexplored(&self, nodes: &[Self]) -> Option<usize> {
        self.edges
            .iter()
            .enumerate()
            .filter_map(|(i, edge)| {
                let target = (2. * self.visits as f32 * edge.prior).sqrt().floor();
                let deficit = target - edge.child.map_or(0, |j| nodes[j].visits) as f32;
                (deficit > 0.).then_some((i, deficit))
            })
            .max_by(|a, b| a.1.total_cmp(&b.1))
            .map(|(i, _)| i)
    }

    pub fn select(&self, nodes: &[Self], rng: &mut Sampler) -> usize {
        if self.edges.len() == 1 {
            return 0;
        }
        let (actor, deviations) = match &self.branch {
            Branch::Decision {
                actor, deviations, ..
            } => (*actor, *deviations),
            Branch::Chance(table) => return table.draw(rng),
            Branch::Terminal | Branch::Automatic(_) => unreachable!(),
        };
        // First play urgency decreases with the prior mass already explored.
        // Values are always from the acting seat, even on consecutive turns.
        let mass: f32 = self
            .edges
            .iter()
            .filter(|e| e.child.is_some())
            .map(|e| e.prior)
            .sum();
        let fpu = self.values[actor] - 0.18 * mass.sqrt();
        let mut scale = 1.5 * ((self.visits + 1) as f32).sqrt();
        if let Some(sum) = deviations.filter(|_| self.visits > 1) {
            // Two prior observations with a standard deviation of 0.4.
            // Keep 15% of the original exploration pressure even when the
            // backed-up values agree. See training/Experiments.md.
            let deviation = ((0.32 + sum) / (self.visits + 1) as f32).sqrt();
            scale *= 0.15 + 0.85 * (deviation / 0.4);
        }
        let mut best = f32::NEG_INFINITY;
        let mut chosen = 0;
        let mut ties = 0;
        for (i, edge) in self.edges.iter().enumerate() {
            let (q, n) = match edge.child {
                Some(child) => (nodes[child].values[actor], nodes[child].visits),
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
