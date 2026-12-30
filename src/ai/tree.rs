//! Each edge selects one legal action. The engine supplies its successor.
use super::{
    scorer::Scorer, utility::RootProjection, Estimate, Evaluate, Evaluation, Forecast, Projection,
    Puct,
};
use crate::{
    frontier::{ActionPoint, Frontier},
    game::{Position, Sampler},
    Result,
};

pub struct Edge {
    pub action: usize,
    pub prior: f32,
    pub child: Option<usize>,
}

pub struct Node {
    /// At decisions retain the original utility for first-play urgency.
    pub frontier: Frontier<f32>,
    pub edges: Vec<Edge>,
    pub visits: u32,
    pub estimate: Estimate,
}

fn edges(actions: impl IntoIterator<Item = usize>, priors: Vec<f32>) -> Vec<Edge> {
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
    pub fn point(&self) -> &ActionPoint {
        let Frontier::Decision(point, _) = &self.frontier else {
            unreachable!()
        };
        point
    }

    pub(super) fn decision(
        point: ActionPoint,
        legal: Vec<usize>,
        priors: Vec<f32>,
        estimate: Estimate,
    ) -> Self {
        let own = estimate.utilities[point.actor];
        Self {
            frontier: Frontier::Decision(point, own),
            edges: edges(legal, priors),
            visits: 0,
            estimate,
        }
    }

    pub(super) async fn expand<G: Evaluate>(
        game: &G,
        position: &Position<G::State>,
        frontier: Frontier,
        evaluator: &mut Scorer<G>,
        projection: &RootProjection<G>,
    ) -> Result<Self> {
        let (frontier, estimate, edges) = match frontier {
            Frontier::Decision(point, legal) => {
                let Evaluation { forecast, logits } =
                    evaluator.predict(game, position, &point, &legal).await?;
                let estimate = projection.project(game, position, forecast)?;
                return Ok(Self::decision(point, legal, logits, estimate));
            }
            Frontier::Terminal { winner } => (
                Frontier::Terminal { winner },
                projection.terminal(game, position, position.result.as_ref().unwrap()),
                vec![],
            ),
            Frontier::Chance(table) => {
                let count = table.ids().len();
                let neutral = Forecast::uniform(game.info().seats.len());
                let estimate = projection.project(game, position, neutral)?;
                (
                    Frontier::Chance(table),
                    estimate,
                    edges(0..count, vec![0.; count]),
                )
            }
        };
        Ok(Self {
            frontier,
            estimate,
            edges,
            visits: 0,
        })
    }

    /// Between batches retain every visited edge. Unvisited actions and
    /// their priors can be regenerated on demand from the exact position.
    pub fn compact(&mut self) {
        if matches!(self.frontier, Frontier::Decision(..))
            && std::mem::size_of_val(self.edges.as_slice()) > 1024
        {
            self.edges.retain(|edge| edge.child.is_some());
            self.edges.shrink_to_fit();
        }
    }

    pub async fn materialize<G: Evaluate>(
        &mut self,
        game: &G,
        position: &Position<G::State>,
        frontier: Frontier,
        evaluator: &mut Scorer<G>,
    ) -> Result<()> {
        let Frontier::Decision(point, legal) = frontier else {
            return Ok(());
        };
        // Compaction only removes edges. The transition has already supplied
        // the full legal list, so no secondary flag or rules query is needed.
        if self.edges.len() == legal.len() {
            return Ok(());
        }
        let prediction = evaluator.predict(game, position, &point, &legal).await?;
        let mut expanded = edges(legal, prediction.logits);
        let mut remaining = expanded.iter_mut();
        for edge in &self.edges {
            remaining
                .find(|next| next.action == edge.action)
                .ok_or("Legal action ordering changed during a search.")?
                .child = edge.child;
        }
        self.edges = expanded;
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
        let (actor, own) = match &self.frontier {
            Frontier::Decision(point, own) => (point.actor, f64::from(*own)),
            Frontier::Chance(table) => return table.draw(rng),
            Frontier::Terminal { .. } => unreachable!(),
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
