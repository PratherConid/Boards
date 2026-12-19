//! Replay derives policy and value labels from measured search statistics.
//! The archive doesn't depend on the learner's choice of loss.
use super::record::{Decision, Event, Record};
use crate::{
    ai::{
        selfplay::{Evidence, Weights},
        Evaluate, ValueHead,
    },
    game::Position,
    moves::Choice,
    Id, Result,
};
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Example {
    /// Number of events before this decision. Several events can share
    /// a ply and several prefixes can share one decision.
    pub node: Id,
    pub ply: usize,
    pub actor: Id,
    pub draft: Vec<Id>,
    pub selected: Id,
    /// Every legal action and its raw visits at this exact prefix.
    pub policy: Vec<(Id, u32)>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub root: Option<Evidence>,
    pub weight: f32,
}

impl Example {
    pub fn targets(&self) -> Result<Weights> {
        match (&self.root, self.draft.is_empty()) {
            (Some(root), true) => root.weights(&self.policy),
            (None, false) => Ok(self
                .policy
                .iter()
                .map(|&(_, n)| (n, f64::from(n)))
                .collect()),
            _ => Err("Root estimates belong only on the first action.".into()),
        }
    }
}

pub(super) fn policy(samples: &[(Vec<Id>, u32)], draft: &[Id], legal: &[usize]) -> Vec<(Id, u32)> {
    let mut by_action = BTreeMap::new();
    for (path, count) in samples {
        if let Some((action, _)) = path.strip_prefix(draft).and_then(|s| s.split_first()) {
            *by_action.entry(*action).or_insert(0) += *count;
        }
    }
    legal
        .iter()
        .map(|&action| {
            let id = Id::from(action);
            (id, by_action.get(&id).copied().unwrap_or(0))
        })
        .collect()
}

/// Conditional policies share unit weight. Forced steps carry no loss.
pub(super) fn examples<G: Evaluate>(
    game: &G,
    p: &Position<G::State>,
    node: Id,
    choice: &Choice,
    samples: &[(Vec<Id>, u32)],
    evidence: Evidence,
) -> Vec<Example> {
    let mut result = Vec::new();
    let mut root = Some(evidence);
    let mut path = choice.selections.clone();
    path.push(game.info().finish().into());
    for (step, &selected) in path.iter().enumerate() {
        let draft = &path[..step];
        let (legal, _) = game
            .inspect(p, &Id::offsets(draft))
            .into_actions(game.info());
        if legal.len() > 1 {
            result.push(Example {
                node,
                ply: p.ply,
                actor: p.actor,
                draft: draft.to_vec(),
                selected,
                policy: policy(samples, draft, &legal),
                root: if step == 0 { root.take() } else { None },
                weight: 0.,
            });
        }
    }
    let count = result.len();
    for row in &mut result {
        row.weight = 1. / count as f32;
    }
    result
}

struct Horizon {
    name: &'static str,
    now: f64,
    future: Vec<f64>,
    labels: Vec<Vec<f32>>,
}

impl Horizon {
    fn observe(&mut self, values: &[f32]) {
        for (target, &value) in self.future.iter_mut().zip(values) {
            *target += self.now * (f64::from(value) - *target);
        }
    }
}

/// One reverse pass over searched decisions, including cheap searches.
/// A rule event or a second action in a move never advances a horizon.
pub(super) fn temporal(
    record: &Record,
    head: &ValueHead,
    sites: usize,
) -> BTreeMap<&'static str, Vec<Vec<f32>>> {
    let horizon = |name, coefficient| Horizon {
        name,
        now: 1. / (1. + sites as f64 * coefficient),
        future: record.values.iter().copied().map(f64::from).collect(),
        labels: Vec::with_capacity(record.examples.len()),
    };
    let mut horizons = [
        horizon("valueLong", 0.176),
        horizon("valueMedium", 0.056),
        horizon("valueShort", 0.016),
    ];
    let mut rows = record.examples.iter().rev().peekable();
    for (node, event) in record.events.iter().enumerate().rev() {
        let Event::Move {
            decision: Decision::Search { values, .. },
            ..
        } = event
        else {
            continue;
        };
        for h in &mut horizons {
            h.observe(values);
        }
        while let Some(row) = rows.next_if(|r| r.node == Id::from(node)) {
            // Actor-relative heads pick a seat only after smoothing. A
            // second turn by the same actor needs no special treatment.
            for h in &mut horizons {
                let target = head.target(&h.future, row.actor.index());
                h.labels.push(target.iter().map(|&x| x as f32).collect());
            }
        }
    }
    horizons
        .into_iter()
        .map(|mut h| {
            h.labels.reverse();
            (h.name, h.labels)
        })
        .collect()
}
