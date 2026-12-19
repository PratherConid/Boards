//! The training interface exports owned statistics, never node indices.
use super::*;
use crate::ai::report::Candidate;
use std::collections::BTreeMap;

pub struct DecisionOptions {
    pub budget: Budget,
    pub search: Sampler,
    pub noise: Option<Sampler>,
    pub force_visits: bool,
    pub record_prefixes: bool,
    pub record_paths: bool,
}

pub struct DecisionStats {
    pub inherited: u32,
    pub inherited_complete: u32,
    pub added: u32,
    pub candidates: Vec<Candidate>,
    pub paths: Vec<(Vec<Id>, u32)>,
    prior_counts: BTreeMap<Vec<usize>, u32>,
}

pub struct Trace {
    pub draft: Vec<Id>,
    pub selected: Id,
    pub inherited: u32,
    /// Action, raw visits and visits forced by root exploration.
    pub actions: Vec<(Id, u32, u32)>,
}

impl Search {
    /// Search one decision at the tip of the played line. Only paths
    /// reaching Finish count toward move sampling, including on reuse.
    pub async fn decision<G: Evaluate>(
        &mut self,
        game: &G,
        id: Id,
        line: &[Position<G::State>],
        evaluator: &mut Scorer<G>,
        mut options: DecisionOptions,
    ) -> Result<DecisionStats> {
        let root = line.last().ok_or("Missing root position.")?;
        self.start(game, id, root, &[], evaluator).await?;
        let finish = game.info().finish();
        let inherited = self.visits();
        let mut inherited_complete = 0;
        let mut prior_counts = BTreeMap::new();
        if inherited > 0 {
            self.walk(0, finish, |choice, i, path| {
                let node = &self.nodes[i];
                if choice.is_some() {
                    inherited_complete += node.visits;
                } else if options.record_prefixes {
                    // A leaf evaluation has no outgoing policy mass.
                    let outgoing = node
                        .edges
                        .iter()
                        .filter_map(|e| e.child)
                        .map(|child| self.nodes[child].visits)
                        .sum();
                    if outgoing > 0 {
                        prior_counts.insert(path.to_vec(), outgoing);
                    }
                }
            });
        }
        self.exploratory.clear();
        if options.force_visits {
            self.exploratory.resize(self.nodes[0].edges.len(), 0);
        }
        if let Some(mut rng) = options.noise {
            self.explore(&mut rng, evaluator.policy.noise);
        }
        self.run(
            game,
            root,
            options.budget,
            &mut options.search,
            evaluator,
            line,
        )
        .await?;
        Ok(DecisionStats {
            inherited,
            inherited_complete,
            prior_counts,
            added: self.visits() - inherited,
            candidates: self.candidates(finish)?,
            paths: if options.record_paths {
                self.distribution(finish)
            } else {
                vec![]
            },
        })
    }

    /// Reconcile target rows with exact paths before combining permutations
    /// for move selection. A prior search can stop at an unfinished prefix.
    fn distribution(&self, finish: usize) -> Vec<(Vec<Id>, u32)> {
        let mut samples = vec![];
        self.walk(0, finish, |choice, i, path| {
            let node = &self.nodes[i];
            let count = if choice.is_some() {
                node.visits
            } else {
                node.visits
                    - node
                        .edges
                        .iter()
                        .filter_map(|e| e.child)
                        .map(|j| self.nodes[j].visits)
                        .sum::<u32>()
            };
            if count > 0 {
                let mut steps = path.iter().copied().map(Id::from).collect::<Vec<_>>();
                if choice.is_some() {
                    steps.push(finish.into());
                }
                samples.push((steps, count));
            }
        });
        samples
    }

    fn explore(&mut self, rng: &mut Sampler, mix: f32) {
        let edges = &mut self.nodes[0].edges;
        // Normalized exponential samples give Dirichlet(1, ..., 1) noise.
        let noise = edges
            .iter()
            .map(|_| -libm::log(1. - rng.fraction()) as f32)
            .collect::<Vec<_>>();
        let sum: f32 = noise.iter().sum();
        if sum > 0. {
            for (e, n) in edges.iter_mut().zip(noise) {
                e.prior = (1. - mix) * e.prior + mix * n / sum;
            }
        }
    }

    pub async fn trace<G: Evaluate>(
        &mut self,
        game: &G,
        position: &Position<G::State>,
        choice: &Choice,
        stats: &DecisionStats,
        evaluator: &mut Scorer<G>,
    ) -> Result<Vec<Trace>> {
        let mut rows = Vec::new();
        let mut draft = Vec::new();
        let mut i = 0;
        for selected in choice.offsets().into_iter().chain([game.info().finish()]) {
            self.nodes[i]
                .materialize(game, position, &draft, evaluator)
                .await?;
            let edges = &self.nodes[i].edges;
            let mut next = None;
            let mut actions = Vec::with_capacity(edges.len());
            for (slot, edge) in edges.iter().enumerate() {
                if selected == edge.action {
                    next = edge.child;
                }
                let visits = edge.child.map_or(0, |child| self.nodes[child].visits);
                let forced = if i == 0 {
                    self.exploratory.get(slot).copied().unwrap_or(0)
                } else {
                    0
                };
                actions.push((edge.action.into(), visits, forced));
            }
            if edges.len() > 1 {
                rows.push(Trace {
                    draft: draft.iter().copied().map(Id::from).collect(),
                    selected: selected.into(),
                    inherited: stats.prior_counts.get(&draft).copied().unwrap_or(0),
                    actions,
                });
            }
            draft.push(selected);
            i = next.ok_or("Missing selected action in search trace.")?;
        }
        Ok(rows)
    }
}
