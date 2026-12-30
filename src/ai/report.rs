use super::{
    tree::{Branch, Edge, Node},
    Tree,
};
use crate::{Id, Info};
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
#[serde(rename_all = "camelCase")]
pub struct ActionStat<'a> {
    action: Id,
    label: &'a str,
    prior: f32,
    visits: u32,
    wins_now: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    values: Option<&'a [f32]>,
    #[serde(skip_serializing_if = "Option::is_none")]
    scores: Option<&'a [f64]>,
}

#[derive(Serialize)]
pub struct Step<'a> {
    actor: Id,
    label: &'a str,
    visits: u32,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Analysis<'a> {
    pub visits: u32,
    pub reused_visits: u32,
    pub nodes: usize,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub ownership: Option<Control>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub recovery: Option<String>,
    pub values: &'a [f32],
    #[serde(skip_serializing_if = "Option::is_none")]
    pub scores: Option<&'a [f64]>,
    pub actions: Vec<ActionStat<'a>>,
    pub line: Vec<Step<'a>>,
}

impl Node {
    fn label<'a>(&self, info: &'a Info, action: usize) -> &'a str {
        if action == info.finish() {
            if self.prefix().is_empty() {
                "Pass"
            } else {
                "Finish"
            }
        } else if let Some(v) = info.board.vertices.get(action) {
            &v.label
        } else {
            &info.palette[action - info.board.len()].label
        }
    }
}

impl Tree {
    fn stat<'a>(&'a self, info: &'a Info, edge: &Edge) -> ActionStat<'a> {
        let root = &self.nodes[0];
        let child = edge.child.map(|id| &self.nodes[id]);
        ActionStat {
            action: edge.action.into(),
            label: root.label(info, edge.action),
            prior: edge.prior,
            visits: child.map_or(0, |c| c.visits),
            wins_now: root.wins(edge, &self.nodes),
            values: child.map(|c| c.estimate.utilities.as_slice()),
            scores: child.and_then(|c| c.estimate.scores.as_deref()),
        }
    }

    /// A line is a preview of searched actions. It never commits a move
    /// and never chooses a continuation through a random outcome.
    pub fn report<'a>(
        &'a self,
        info: &'a Info,
        reused_visits: u32,
        recovery: Option<String>,
    ) -> Analysis<'a> {
        let root = &self.nodes[0];
        let actions = root
            .ranked(&self.nodes)
            .into_iter()
            .map(|edge| self.stat(info, edge))
            .collect();
        let mut line = vec![];
        let mut node = root;
        while let Branch::Decision { actor, .. } = node.branch {
            if line.len() == 8 || node.visits == 0 {
                break;
            }
            let best = node.best(&self.nodes);
            let Some(child) = best.child else { break };
            let label = node.label(info, best.action);
            node = &self.nodes[child];
            line.push(Step {
                actor: actor.into(),
                label,
                visits: node.visits,
            });
        }
        Analysis {
            visits: root.visits,
            reused_visits,
            nodes: self.nodes.len(),
            ownership: self.ownership.as_ref().and_then(Ownership::summary),
            recovery,
            values: &root.estimate.utilities,
            scores: root.estimate.scores.as_deref(),
            actions,
            line,
        }
    }
}
