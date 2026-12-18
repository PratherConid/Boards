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
    /// Legal action, raw visits and visits after removing forced exploration.
    pub policy: Vec<(Id, u32, u32)>,
    pub weight: f32,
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
        let policy = row
            .actions
            .into_iter()
            .map(|(id, visits, forced)| {
                let adjusted = if visits == best {
                    visits
                } else {
                    visits - forced
                };
                (id, visits, adjusted)
            })
            .collect();
        Example {
            node,
            ply,
            actor,
            draft: row.draft,
            selected: row.selected,
            policy,
            weight: 1. / count as f32,
        }
    })
}
