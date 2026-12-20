//! Replay derives policy and value labels from measured search statistics.
//! The archive doesn't depend on the learner's choice of loss.
use crate::{
    ai::{
        selfplay::{Evidence, Weights},
        Evaluate,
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
