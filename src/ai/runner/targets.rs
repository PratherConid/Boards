//! Replay derives policy and value labels from measured search statistics.
//! The archive doesn't depend on the learner's choice of loss.
use super::record::{Decision, Record};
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

/// Each checked prefix retains its original mask, raw visit counts and
/// optional root evidence together with the derived policy weights.
pub(super) struct Verified<'a> {
    pub example: &'a Example,
    pub weights: Weights,
}

pub(super) struct Prefix<'a> {
    pub policy: Verified<'a>,
    pub features: crate::ai::Features,
}

pub(super) struct DecisionRows<'a> {
    pub prefixes: Vec<Prefix<'a>>,
    pub utility: &'a [f32],
    pub temporal: Vec<Vec<f32>>,
    pub phase: usize,
}

struct Horizon {
    now: f64,
    future: Vec<f64>,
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
pub(super) fn label<'a>(
    record: &'a Record,
    head: &ValueHead,
    sites: usize,
    groups: Vec<Vec<Prefix<'a>>>,
) -> Vec<DecisionRows<'a>> {
    let mut horizons: Vec<_> = crate::ai::ports::horizons()
        .iter()
        .map(|(_, k)| Horizon {
            now: 1. / (1. + sites as f64 * k),
            future: record.values.iter().copied().map(f64::from).collect(),
        })
        .collect();
    let mut decisions = Vec::with_capacity(groups.len());
    let mut groups = groups.into_iter().rev().peekable();
    let total = record.searches.iter().sum::<u64>() as usize;
    let mut turn = total;
    for (node, event) in record.events.iter().enumerate().rev() {
        let Some(Decision::Search { values, .. }) = event.trace.as_ref().map(|t| &t.decision)
        else {
            continue;
        };
        turn -= 1;
        for h in &mut horizons {
            h.observe(values);
        }
        if let Some(prefixes) = groups.next_if(|rows| rows[0].policy.example.node.index() == node) {
            // Actor-relative heads pick a seat only after smoothing. All
            // the prefixes in a decision share the actor and value labels.
            let actor = prefixes[0].policy.example.actor.index();
            let temporal = horizons
                .iter()
                .map(|h| {
                    head.target(&h.future, actor)
                        .iter()
                        .map(|&v| v as f32)
                        .collect()
                })
                .collect();
            decisions.push(DecisionRows {
                prefixes,
                utility: head.target(&record.values, actor),
                temporal,
                // Center each decision in its third of the searched continuation.
                phase: (2 * turn + 1) * 3 / (2 * total),
            });
        }
    }
    debug_assert!(groups.next().is_none());
    decisions.reverse();
    decisions
}
