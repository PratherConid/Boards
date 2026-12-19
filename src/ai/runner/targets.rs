use crate::{ai::search::Trace, Id};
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
    /// Outgoing edge visits at this prefix before the current search.
    pub inherited: u32,
    /// Legal action, raw visits and visits after removing forced exploration.
    pub policy: Vec<(Id, u32, u32)>,
    /// Nonzero root overrides, in the same order as the legal mask.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub overrides: Vec<(Id, u32)>,
    pub weight: f32,
}

fn adjusted(raw: u32, best: u32, forced: u32) -> u32 {
    if raw == best {
        raw
    } else {
        raw - forced
    }
}

impl Example {
    pub fn valid_pruning(&self) -> bool {
        if !self.draft.is_empty() && !self.overrides.is_empty() {
            return false;
        }
        let best = self.policy.iter().map(|e| e.1).max().unwrap_or(0);
        let mut overrides = self.overrides.iter().copied().peekable();
        for &(id, raw, target) in &self.policy {
            let forced = match overrides.next_if(|&(action, _)| action == id) {
                Some((_, n)) if n > 0 && n <= raw => n,
                Some(_) => return false,
                None => 0,
            };
            if adjusted(raw, best, forced) != target {
                return false;
            }
        }
        overrides.next().is_none()
    }
}

/// Each decision has unit weight, regardless of its number of choices.
pub(super) fn examples(
    node: Id,
    ply: usize,
    actor: Id,
    trace: Vec<Trace>,
) -> impl Iterator<Item = Example> {
    let count = trace.len();
    trace.into_iter().map(move |row| {
        let best = row.actions.iter().map(|a| a.1).max().unwrap();
        let mut overrides = Vec::new();
        let policy = row
            .actions
            .into_iter()
            .map(|(id, visits, forced)| {
                if forced > 0 {
                    overrides.push((id, forced));
                }
                (id, visits, adjusted(visits, best, forced))
            })
            .collect();
        Example {
            node,
            ply,
            actor,
            draft: row.draft,
            selected: row.selected,
            inherited: row.inherited,
            policy,
            overrides,
            weight: 1. / count as f32,
        }
    })
}
