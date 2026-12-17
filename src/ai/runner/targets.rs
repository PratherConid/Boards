use crate::{
    ai::{scorer::Scorer, Evaluate, Search},
    game::{Position, Sampler},
    moves::Choice,
    Id, Result,
};
use serde::{Deserialize, Serialize};

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Example {
    /// Number of recorded events before the decision. Several events can
    /// share a ply, and several examples can share the same position.
    pub node: Id,
    pub ply: usize,
    pub actor: Id,
    pub draft: Vec<Id>,
    pub selected: Id,
    /// Legal action, raw visits and visits after removing forced exploration.
    pub policy: Vec<(Id, u32, u32)>,
    pub weight: f32,
}

impl Search {
    pub(super) fn explore(&mut self, rng: &mut Sampler, full_budget: bool) {
        let edges = &mut self.nodes[0].edges;
        if full_budget {
            self.exploratory = vec![0; edges.len()];
        }
        // Normalized exponential samples give Dirichlet(1, ..., 1) noise.
        let noise = edges
            .iter()
            .map(|_| -libm::log(1. - rng.fraction()) as f32)
            .collect::<Vec<_>>();
        let sum: f32 = noise.iter().sum();
        if sum > 0. {
            for (e, n) in edges.iter_mut().zip(noise) {
                e.prior = 0.80 * e.prior + 0.20 * n / sum;
            }
        }
    }

    pub(super) async fn examples<G: Evaluate>(
        &mut self,
        game: &G,
        position: &Position<G::State>,
        node: Id,
        choice: &Choice,
        evaluator: &mut Scorer<G>,
    ) -> Result<Vec<Example>> {
        let mut rows = Vec::new();
        let mut draft = Vec::new();
        let mut i = 0;
        for selected in choice.offsets().into_iter().chain([game.info().finish()]) {
            self.nodes[i]
                .materialize(game, position, &draft, evaluator)
                .await?;
            let edges = &self.nodes[i].edges;
            let mut next = None;
            let mut best = 0;
            let mut policy = Vec::with_capacity(edges.len());
            for edge in edges {
                if selected == edge.action {
                    next = edge.child;
                }
                let visits = edge.child.map_or(0, |child| self.nodes[child].visits);
                best = best.max(visits);
                policy.push((Id::from(edge.action), visits, visits));
            }
            if edges.len() > 1 {
                if i == 0 {
                    for ((_, visits, target), forced) in policy.iter_mut().zip(&self.exploratory) {
                        if *visits < best {
                            *target -= forced;
                        }
                    }
                }
                rows.push(Example {
                    node,
                    ply: position.ply,
                    actor: position.actor,
                    draft: draft.iter().copied().map(Id::from).collect(),
                    selected: selected.into(),
                    policy,
                    weight: 1.,
                });
            }
            draft.push(selected);
            i = next.ok_or("Missing selected action in search trace.")?;
        }
        let count = rows.len();
        for row in &mut rows {
            row.weight = 1. / count as f32;
        }
        Ok(rows)
    }
}
