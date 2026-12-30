//! The tree stores one edge per legal action. A child may still belong to
//! the same player on exactly the same board with a longer selection prefix.
use super::{
    scorer::Scorer, utility::RootProjection, Estimate, Evaluate, Evaluation, Forecast, Projection,
    Puct,
};
use crate::{
    game::{Game, Position, Sampler, Status},
    moves::{ActionPoint, MoveInput},
    sampling::ChanceTable,
    Result,
};
use std::rc::Rc;

pub enum Branch {
    Decision {
        actor: usize,
        prefix: Vec<usize>,
        own_utility: f32,
        sparse: bool,
    },
    Chance(ChanceTable),
    Terminal {
        winner: Option<usize>,
    },
}

pub struct Edge {
    pub action: usize,
    pub prior: f32,
    pub child: Option<usize>,
}

pub struct Node {
    pub branch: Branch,
    pub edges: Vec<Edge>,
    pub visits: u32,
    pub estimate: Estimate,
}

/// An edge reaches the next choice in this move, a new turn, a chance event
/// or the game result. No simulated position is retained by the tree.
pub(super) enum Frontier {
    Decision(ActionPoint),
    Chance(ChanceTable),
    Terminal,
}

fn edges(actions: Vec<usize>, priors: Vec<f32>) -> Vec<Edge> {
    actions
        .into_iter()
        .zip(priors)
        .map(|(action, prior)| Edge {
            action,
            prior,
            child: None,
        })
        .collect()
}

impl Node {
    pub(super) fn decision(
        point: ActionPoint,
        actor: usize,
        priors: Vec<f32>,
        estimate: Estimate,
    ) -> Self {
        Self {
            branch: Branch::Decision {
                actor,
                prefix: point.prefix,
                own_utility: estimate.utilities[actor],
                sparse: false,
            },
            edges: edges(point.legal, priors),
            visits: 0,
            estimate,
        }
    }

    pub fn prefix(&self) -> &[usize] {
        let Branch::Decision { prefix, .. } = &self.branch else {
            unreachable!()
        };
        prefix
    }

    pub(super) fn follow<G: Game>(
        &self,
        game: &G,
        parent: &Rc<Position<G::State>>,
        action: usize,
    ) -> Result<(Rc<Position<G::State>>, Frontier)> {
        let mut next = match &self.branch {
            Branch::Decision { prefix, .. } => {
                let mut path = prefix.clone();
                path.push(action);
                match game.next_action(parent, path)? {
                    MoveInput::Select(point) => {
                        return Ok((Rc::clone(parent), Frontier::Decision(point)))
                    }
                    MoveInput::Complete(choice) => game.play(parent, &choice)?,
                }
            }
            Branch::Chance(table) => game.resolve(parent, &table.ids()[action])?,
            Branch::Terminal { .. } => unreachable!(),
        };
        let frontier = loop {
            match game.status(&next) {
                Status::Terminal { .. } => break Frontier::Terminal,
                Status::Chance { outcomes } => break Frontier::Chance(ChanceTable::new(outcomes)?),
                Status::Forced { choice, .. } => next = game.play(&next, &choice)?,
                Status::Decision { .. } => {
                    // A new turn is a value leaf even if there is only one possible
                    // move. Playing through forced turns here could cycle forever.
                    let (legal, _) = game.inspect(&next, &[]).into_actions(game.info());
                    if legal.is_empty() {
                        return Err("No legal action at a player turn.".into());
                    }
                    break Frontier::Decision(ActionPoint {
                        prefix: vec![],
                        legal,
                    });
                }
            }
        };
        Ok((Rc::new(next), frontier))
    }

    pub(super) async fn expand<G: Evaluate>(
        game: &G,
        position: &Position<G::State>,
        frontier: Frontier,
        evaluator: &mut Scorer<G>,
        projection: &RootProjection<G>,
    ) -> Result<Self> {
        let (branch, estimate, edges) = match frontier {
            Frontier::Decision(point) => {
                let Evaluation { forecast, logits } = evaluator
                    .predict(game, position, &point.prefix, &point.legal)
                    .await?;
                let estimate = projection.project(game, position, forecast)?;
                return Ok(Self::decision(
                    point,
                    position.actor.index(),
                    logits,
                    estimate,
                ));
            }
            Frontier::Terminal => {
                let result = position.result.as_ref().unwrap();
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
            Frontier::Chance(table) => {
                let count = table.ids().len();
                let estimate = projection.project(
                    game,
                    position,
                    Forecast::uniform(game.info().seats.len()),
                )?;
                (
                    Branch::Chance(table),
                    estimate,
                    edges((0..count).collect(), vec![0.; count]),
                )
            }
        };
        Ok(Self {
            branch,
            estimate,
            edges,
            visits: 0,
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
        evaluator: &mut Scorer<G>,
    ) -> Result<()> {
        let Branch::Decision { sparse, prefix, .. } = &mut self.branch else {
            return Ok(());
        };
        if !*sparse {
            return Ok(());
        }
        let (legal, _) = game.inspect(position, prefix).into_actions(game.info());
        let prediction = evaluator.predict(game, position, prefix, &legal).await?;
        let mut expanded = edges(legal, prediction.logits);
        let mut remaining = expanded.iter_mut();
        for edge in &self.edges {
            remaining
                .find(|next| next.action == edge.action)
                .ok_or("Legal action ordering changed during a search.")?
                .child = edge.child;
        }
        self.edges = expanded;
        *sparse = false;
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
            Branch::Terminal { .. } => unreachable!(),
        };
        let mut visits = 0;
        let mut mass = 0.;
        for edge in &self.edges {
            if let Some(child) = edge.child {
                visits += nodes[child].visits;
                mass += f64::from(edge.prior);
            }
        }
        // Include the node's own evaluation exactly once in the
        // FPU mean. A fresh root has never been a search leaf.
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
