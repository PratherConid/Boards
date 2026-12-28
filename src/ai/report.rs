use super::{tree::Branch, utility::merge_scores, Evaluate, Search};
use crate::{game::Position, moves::Choice, Id, Result};
use serde::Serialize;
use std::collections::BTreeMap;

/// Root-level observations for this analysis only. No ownership vector
/// is stored per tree node or folded into the policy or value.
#[derive(Default)]
pub(super) struct Ownership {
    samples: u32,
    counts: Vec<BTreeMap<u64, u32>>,
}

impl Ownership {
    pub fn record(&mut self, colors: Vec<u64>) {
        self.samples += 1;
        self.counts.resize_with(colors.len(), Default::default);
        for (counts, color) in self.counts.iter_mut().zip(colors) {
            if color != 0 {
                *counts.entry(color).or_default() += 1;
            }
        }
    }

    fn summary(&self) -> Option<Control> {
        if self.samples == 0 {
            return None;
        }
        let points = self
            .counts
            .iter()
            .map(|counts| {
                counts
                    .iter()
                    .find(|(_, n)| **n > self.samples / 2)
                    .map(|(&color, &count)| {
                        (Id::new(color - 1), count as f32 / self.samples as f32)
                    })
            })
            .collect();
        Some(Control {
            samples: self.samples,
            points,
        })
    }
}

#[derive(Serialize)]
pub struct Control {
    samples: u32,
    points: Vec<Option<(Id, f32)>>,
}

#[derive(Serialize)]
pub struct Candidate {
    #[serde(flatten)]
    pub choice: Choice,
    #[serde(skip)]
    path: usize,
    #[serde(rename = "winsNow")]
    pub wins_now: bool,
    pub visits: u32,
    pub values: Vec<f32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub scores: Option<Vec<f64>>,
}

#[derive(Serialize)]
pub struct Step {
    actor: Id,
    #[serde(flatten)]
    choice: Choice,
    visits: u32,
}

#[derive(Serialize)]
pub struct ActionStat {
    pub action: Id,
    pub prior: f32,
    pub visits: u32,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Analysis {
    pub visits: u32,
    pub reused_visits: u32,
    pub nodes: usize,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub ownership: Option<Control>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub recovery: Option<Choice>,
    pub values: Vec<f32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub scores: Option<Vec<f64>>,
    pub candidates: Vec<Candidate>,
    pub policy: Vec<ActionStat>,
    pub line: Vec<Step>,
}

impl Search {
    /// Preserve selection order even when the structured move describes
    /// an unordered group of sites. Siblings reuse a single path buffer.
    pub(super) fn paths<'a>(
        &'a self,
        start: usize,
        finish: usize,
        mut visit: impl FnMut(&'a Choice, usize, &[usize]),
    ) {
        let mut path = if start == 0 {
            self.prefix.clone()
        } else {
            vec![]
        };
        let mut stack = vec![(start, path.len(), None)];
        while let Some((i, depth, selection)) = stack.pop() {
            path.truncate(depth);
            if let Some(action) = selection {
                path.push(action);
            }
            let node = &self.nodes[i];
            let Branch::Decision { complete, .. } = &node.branch else {
                continue;
            };
            for edge in &node.edges {
                let Some(child) = edge.child else {
                    continue;
                };
                if edge.action == finish {
                    if let Some(choice) = complete {
                        visit(choice, child, &path);
                    }
                } else {
                    stack.push((child, path.len(), Some(edge.action)));
                }
            }
        }
    }

    /// Report each *complete* decision, including optional Finish. Combining
    /// permutations here never shares statistics between search paths.
    fn ranked(&self, start: usize, finish: usize, actor: usize) -> Vec<Candidate> {
        let mut candidates = BTreeMap::new();
        self.paths(start, finish, |choice, child, path| {
            let next = &self.nodes[child];
            let candidate = candidates
                .entry(&choice.r#move)
                .or_insert_with(|| Candidate {
                    choice: choice.clone(),
                    path: child,
                    // A sampled chance result is never a proof of a win.
                    wins_now: matches!(next.branch, Branch::Terminal { winner: Some(seat) } if seat == actor),
                    visits: 0,
                    values: vec![0.; next.estimate.utilities.len()],
                    scores: None,
                });
            if candidate.visits == 0 || next.visits > self.nodes[candidate.path].visits {
                candidate.path = child;
                candidate.choice.selections = path.iter().copied().map(Id::from).collect();
            }
            candidate.visits += next.visits;
            merge_scores(
                &mut candidate.scores,
                &next.estimate.scores,
                next.visits,
                candidate.visits,
            );
            for (mean, &value) in candidate.values.iter_mut().zip(&next.estimate.utilities) {
                *mean += (value - *mean) * next.visits as f32 / candidate.visits as f32;
            }
        });
        let mut candidates = candidates.into_values().collect::<Vec<_>>();
        candidates.sort_by(|a, b| {
            b.wins_now
                .cmp(&a.wins_now)
                .then_with(|| b.visits.cmp(&a.visits))
                .then_with(|| b.values[actor].total_cmp(&a.values[actor]))
        });
        candidates
    }

    pub fn candidates(&self, finish: usize) -> Result<Vec<Candidate>> {
        let root = self.nodes.first().ok_or("Search has not started.")?;
        let Branch::Decision { actor, .. } = root.branch else {
            return Err("No decision at this position.".into());
        };
        let candidates = self.ranked(0, finish, actor);
        if candidates.is_empty() {
            return Err("Search did not complete a decision.".into());
        }
        Ok(candidates)
    }

    /// The principal variation contains only decisions. The rules replay
    /// forced steps themselves. Never present a random outcome as a choice.
    fn principal_line(&self, finish: usize, first: &Candidate) -> Vec<Step> {
        let mut line = vec![];
        let mut index = 0;
        while line.len() < 8 {
            match self.nodes[index].branch {
                Branch::Decision { actor, .. } => {
                    let replies;
                    let best = if index == 0 {
                        first
                    } else {
                        replies = self.ranked(index, finish, actor);
                        let Some(top) = replies.first() else {
                            break;
                        };
                        top
                    };
                    line.push(Step {
                        actor: actor.into(),
                        choice: best.choice.clone(),
                        visits: best.visits,
                    });
                    index = best.path;
                }
                Branch::Automatic(_) => {
                    let Some(next) = self.nodes[index].edges[0].child else {
                        break;
                    };
                    index = next;
                }
                Branch::Chance(_) | Branch::Terminal { .. } => break,
            }
        }
        line
    }

    pub fn report<G: Evaluate>(
        &self,
        game: &G,
        position: &Position<G::State>,
        reused_visits: u32,
    ) -> Result<Analysis> {
        let finish = game.info().finish();
        let candidates = self.candidates(finish)?;
        let root = &self.nodes[0];
        let policy = root
            .edges
            .iter()
            .map(|edge| ActionStat {
                action: edge.action.into(),
                prior: edge.prior,
                visits: edge.child.map_or(0, |i| self.nodes[i].visits),
            })
            .collect();
        Ok(Analysis {
            visits: root.visits,
            reused_visits,
            nodes: self.nodes.len(),
            ownership: self.ownership.as_ref().and_then(Ownership::summary),
            recovery: if self.prefix.is_empty() {
                game.recovery_move(position)
            } else {
                None
            },
            values: root.estimate.utilities.clone(),
            scores: root.estimate.scores.clone(),
            line: self.principal_line(finish, &candidates[0]),
            candidates,
            policy,
        })
    }
}
