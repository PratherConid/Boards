use super::{
    scorer::Scorer, utility::RootProjection, Estimate, Evaluate, Forecast, Projection, Puct,
};
use crate::{
    game::{Position, Sampler, Status},
    moves::Choice,
    sampling::ChanceTable,
    Result,
};

pub enum Branch {
    Decision {
        sparse: bool,
        // FPU blends the actor's original evaluation with the search mean.
        own_utility: f32,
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

/// A decision is decoded once. At the root its unprojected forecast also
/// initializes the objective shared by the entire search.
pub(super) struct Decision {
    pub forecast: Forecast,
    edges: Vec<Edge>,
    complete: Option<Choice>,
}

impl Decision {
    pub async fn evaluate<G: Evaluate>(
        game: &G,
        position: &Position<G::State>,
        draft: &[usize],
        evaluator: &mut Scorer<G>,
        require_forecast: bool,
    ) -> Result<Self> {
        let (actions, complete) = game.inspect(position, draft).into_actions(game.info());
        if actions.is_empty() {
            return Err("No legal continuation of this draft.".into());
        }
        let (forecast, priors) = if actions.len() == 1 && !require_forecast {
            (Forecast::uniform(game.info().seats.len()), vec![1.])
        } else {
            let evaluation = evaluator.predict(game, position, draft, &actions).await?;
            (evaluation.forecast, evaluation.logits)
        };
        let edges = actions
            .into_iter()
            .zip(priors)
            .map(|(action, prior)| Edge {
                action,
                prior,
                child: None,
            })
            .collect();
        Ok(Self {
            forecast,
            edges,
            complete,
        })
    }

    pub fn project<G: Evaluate>(
        self,
        game: &G,
        position: &Position<G::State>,
        actor: usize,
        projection: &RootProjection<G>,
    ) -> Result<Node> {
        let estimate = projection.project(game, position, self.forecast)?;
        Ok(Node {
            branch: Branch::Decision {
                sparse: false,
                own_utility: estimate.utilities[actor],
                actor,
                complete: self.complete,
            },
            edges: self.edges,
            visits: 0,
            estimate,
        })
    }
}

impl Node {
    pub async fn expand<G: Evaluate>(
        game: &G,
        position: &Position<G::State>,
        draft: &[usize],
        evaluator: &mut Scorer<G>,
        projection: &RootProjection<G>,
    ) -> Result<Self> {
        let neutral =
            || projection.project(game, position, Forecast::uniform(game.info().seats.len()));
        let (branch, estimate, edges) = match game.status(position) {
            Status::Terminal { result } => {
                let winner = match result.winners.as_slice() {
                    [seat] => Some(seat.index()),
                    _ => None,
                };
                (
                    Branch::Terminal { winner },
                    projection.terminal(game, position, result),
                    vec![],
                )
            }
            Status::Forced { choice, .. } => (
                Branch::Automatic(choice),
                neutral()?,
                vec![Edge {
                    action: 0,
                    prior: 1.,
                    child: None,
                }],
            ),
            Status::Chance { outcomes } => {
                let table = ChanceTable::new(outcomes)?;
                let edges = (0..table.ids().len())
                    .map(|action| Edge {
                        action,
                        prior: 0.,
                        child: None,
                    })
                    .collect();
                (Branch::Chance(table), neutral()?, edges)
            }
            Status::Decision { actor } => {
                return Decision::evaluate(game, position, draft, evaluator, false)
                    .await?
                    .project(game, position, actor.index(), projection);
            }
        };
        Ok(Self {
            branch,
            edges,
            visits: 0,
            estimate,
        })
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
            let mut expanded = Decision::evaluate(game, position, draft, evaluator, false).await?;
            restore_children(
                &self.edges,
                expanded.edges.iter_mut().map(|edge| (edge.action, edge)),
                |edge, child| edge.child = Some(child),
            )?;
            self.edges = expanded.edges;
            *sparse = false;
        }
        Ok(())
    }

    pub fn record(&mut self, sample: &Estimate) {
        self.visits += 1;
        self.estimate.update(sample, self.visits);
    }

    pub fn select(
        &self,
        nodes: &[Self],
        rng: &mut Sampler,
        puct: &Puct,
        use_root_fpu: bool,
    ) -> usize {
        if self.edges.len() == 1 {
            return 0;
        }
        let (actor, own) = match &self.branch {
            Branch::Decision {
                actor, own_utility, ..
            } => (*actor, f64::from(*own_utility)),
            Branch::Chance(table) => return table.draw(rng),
            Branch::Terminal { .. } | Branch::Automatic(_) => unreachable!(),
        };
        let mut visits = 0;
        let mut mass = 0.;
        for edge in &self.edges {
            if let Some(child) = edge.child {
                visits += nodes[child].visits;
                mass += f64::from(edge.prior);
            }
        }
        // Like Goes, include the node's own evaluation exactly once in the
        // FPU mean. A fresh root or draft may never have been a search leaf.
        let mut mean = f64::from(self.estimate.utilities[actor]);
        if self.visits == visits {
            mean += (own - mean) / (f64::from(visits) + 1.);
        }
        let fpu = puct.first_play(own, mean, mass, use_root_fpu);
        let scale = puct.scale(visits);
        let mut best = f64::NEG_INFINITY;
        let mut chosen = 0;
        let mut ties = 0;
        for (i, edge) in self.edges.iter().enumerate() {
            let (q, n) = match edge.child {
                Some(child) => (
                    f64::from(nodes[child].estimate.utilities[actor]),
                    nodes[child].visits,
                ),
                None => (fpu, 0),
            };
            let score = q + scale * f64::from(edge.prior) / (1. + f64::from(n));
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
