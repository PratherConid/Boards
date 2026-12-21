//! Finalized supervision. Each game owns its static inputs and final labels,
//! each searched decision owns its value targets, and each non-forced prefix
//! owns just its observation and sparse policy.
use super::{
    record::{Decision as SearchDecision, Record},
    targets::Example,
};
use crate::{
    ai::{
        tensors::{allocated, StaticInputs},
        Features, ValueHead,
    },
    Result,
};
use serde::{Deserialize, Serialize};
use std::rc::Rc;

#[derive(Serialize, Deserialize, Clone, Copy, PartialEq, clap::ValueEnum)]
#[serde(rename_all = "lowercase")]
pub enum PolicyTarget {
    Raw,
    Pruned,
    Lcb,
}

#[derive(Serialize, Deserialize)]
pub struct GameRecord {
    pub topology: StaticInputs,
    pub owner: Vec<i64>,
    pub decisions: Vec<Decision>,
}

#[derive(Serialize, Deserialize)]
pub struct Decision {
    pub rows: Box<[Row]>,
    pub outcomes: Box<[f32]>,
    pub temporal: Box<[f32]>,
    pub phase: usize,
}

impl Decision {
    pub fn weight(&self) -> f32 {
        1. / self.rows.len() as f32
    }
}

#[derive(Serialize, Deserialize)]
pub struct Row {
    pub features: Features,
    pub prefix: usize,
    pub policy: Box<[(usize, f32)]>,
}

impl Row {
    pub fn new(
        features: Features,
        example: &Example,
        weights: &[(u32, f64)],
        target: PolicyTarget,
    ) -> Result<Self> {
        let mut policy: Box<[_]> = example
            .policy
            .iter()
            .zip(weights)
            .map(|(&(action, raw), &(kept, lcb))| {
                let weight = match target {
                    PolicyTarget::Raw => raw as f32,
                    PolicyTarget::Pruned => kept as f32,
                    PolicyTarget::Lcb => lcb as f32,
                };
                (action.index(), weight)
            })
            .collect();
        let sum = policy.iter().map(|(_, w)| w).sum::<f32>();
        if !sum.is_finite() || sum <= 0. {
            return Err("Empty policy supervision.".into());
        }
        for (_, weight) in &mut policy {
            *weight /= sum;
        }
        Ok(Self {
            features,
            prefix: example.draft.len(),
            policy,
        })
    }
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

impl GameRecord {
    /// One reverse pass over searched decisions, including cheap searches.
    /// A rule event or a second action in a move never advances a horizon.
    pub fn finish(
        record: &Record,
        terminal: &[f32],
        head: &ValueHead,
        topology: StaticInputs,
        groups: Vec<(usize, usize, Vec<Row>)>,
    ) -> Self {
        let sites = topology.vertices();
        let mut horizons: Vec<_> = crate::ai::ports::horizons()
            .iter()
            .map(|(_, k)| Horizon {
                now: 1. / (1. + sites as f64 * k),
                future: terminal.iter().copied().map(f64::from).collect(),
            })
            .collect();
        let mut decisions = Vec::with_capacity(groups.len());
        let mut groups = groups.into_iter().rev().peekable();
        let total = record.searches.iter().sum::<u64>() as usize;
        let mut turn = total;
        for (node, event) in record.events.iter().enumerate().rev() {
            let Some(SearchDecision::Search { outcomes, .. }) =
                event.trace.as_ref().map(|t| &t.decision)
            else {
                continue;
            };
            turn -= 1;
            for h in &mut horizons {
                h.observe(outcomes);
            }
            if let Some((_, actor, rows)) = groups.next_if(|(index, ..)| *index == node) {
                // Actor-relative heads pick a seat only after smoothing. All
                // the prefixes in a decision share the actor and value labels.
                let temporal = horizons
                    .iter()
                    .flat_map(|h| head.target(&h.future, actor))
                    .map(|&v| v as f32)
                    .collect();
                decisions.push(Decision {
                    rows: rows.into_boxed_slice(),
                    outcomes: head.target(terminal, actor).into(),
                    temporal,
                    // Center each decision in its third of the searched continuation.
                    phase: (2 * turn + 1) * 3 / (2 * total),
                });
            }
        }
        debug_assert!(groups.next().is_none());
        decisions.reverse();
        let owner = record
            .ownership
            .as_ref()
            .map(|v| v.iter().map(|&x| x as i64).collect())
            .unwrap_or_else(|| vec![-1; sites]);
        Self {
            topology,
            owner,
            decisions,
        }
    }

    /// A decision is sampled as a whole, even when its prefixes occupy
    /// several rows. Only these indices are copied into the minibatch.
    pub fn picks<'a>(
        self: &'a Rc<Self>,
        family: &'a Rc<str>,
        decision: usize,
    ) -> impl ExactSizeIterator<Item = Pick> + 'a {
        (0..self.decisions[decision].rows.len()).map(move |row| Pick {
            game: self.clone(),
            family: family.clone(),
            decision,
            row,
        })
    }

    pub fn bytes(&self) -> usize {
        let mut bytes = size_of::<Self>()
            + self.topology.bytes()
            + allocated(&self.owner)
            + allocated(&self.decisions);
        for decision in &self.decisions {
            bytes += size_of_val(&*decision.rows)
                + size_of_val(&*decision.outcomes)
                + size_of_val(&*decision.temporal);
            for row in &decision.rows {
                bytes += allocated(&row.features.nodes)
                    + allocated(&row.features.context)
                    + size_of_val(&*row.policy);
            }
        }
        bytes
    }
}

/// One minibatch index. Owning the reference pins the source game even
/// if a subsequent draw evicts it from the bounded replay store.
pub struct Pick {
    pub family: Rc<str>,
    pub game: Rc<GameRecord>,
    decision: usize,
    row: usize,
}

impl Pick {
    pub fn decision(&self) -> &Decision {
        &self.game.decisions[self.decision]
    }

    pub fn row(&self) -> &Row {
        &self.decision().rows[self.row]
    }
}
