//! Finalized supervision. Each game owns its static inputs and final labels,
//! each trained decision owns its temporal targets, and each non-forced prefix
//! indexes the same sequence of search policies.
mod positions;
mod temporal;
use super::record::Record;
use crate::ai::{
    pairwise, targets::NetworkHeads, tensors::StaticInputs, Estimate, Features, OutputBinding,
};
pub(super) use positions::Observations;
use std::sync::Arc;
pub(super) use temporal::Horizon;

pub struct GameRecord {
    pub topology: StaticInputs,
    /// Labels remain in game order until this learner packs a batch.
    pub outputs: OutputBinding,
    pub owner: Vec<i64>,
    pub score_scale: f32,
    /// Final comparisons, utilities and scores are always in fixed seat order.
    pub terminal: Estimate,
    /// One timeline for all prefixes and sample copies, in game action IDs.
    policies: Policies,
    rows: Vec<Row>,
    /// One index per sampled copy. Even highly surprising moves share all
    /// feature tensors, temporal targets and policies across their copies.
    sample_indices: Vec<usize>,
}

/// One sampled search, shared by any repeated copies in the replay window.
pub struct Row {
    pub features: Features,
    pub prefix: usize,
    pub policy_index: usize,
    pub future: Vec<Arc<[u64]>>,
    pub temporal: temporal::Targets,
    pub phase: usize,
}

/// Every legal action of a search, including actions with zero visits.
pub(super) type Policy = [(usize, f32)];

/// One slot per non-forced choice. Slots outside the requested windows
/// need no storage for legal actions.
#[derive(Default)]
pub(super) struct Policies(Vec<Box<Policy>>);

impl Policies {
    pub fn len(&self) -> usize {
        self.0.len()
    }

    /// Offset zero is the current policy. Past the end there is no loss.
    pub fn at(&self, index: usize, offset: usize) -> &Policy {
        self.0[index..].get(offset).map_or(&[], Box::as_ref)
    }
}

/// Use the pairwiseAhead order. Subtract final points before the learner
/// rounds to f32, so even a small lead between large totals is preserved.
pub(super) fn score_margins(scores: &[f64]) -> impl Iterator<Item = f64> + '_ {
    pairwise::pairs(scores.len()).map(move |(a, b)| scores[a] - scores[b])
}

impl GameRecord {
    /// One reverse pass over searched decisions, including cheap searches.
    pub fn finish(
        record: &Record,
        terminal: Estimate,
        score_scale: f32,
        topology: StaticInputs,
        outputs: OutputBinding,
        mut observations: Observations,
        heads: &NetworkHeads,
    ) -> Self {
        let sites = topology.vertices();
        let mut timeline = temporal::Timeline::new(sites, &terminal, heads);
        let total = observations.policies.len();
        let mut rows = Vec::with_capacity(observations.samples.len());
        let mut sample_indices = Vec::with_capacity(observations.samples.len());
        for root in record.roots().rev() {
            if observations.samples.is_empty() {
                break;
            }
            timeline.observe(&root.pairwise_ahead, root.scores.as_deref());
            if root.copies > 0 {
                let sample = observations.samples.pop().unwrap();
                sample_indices.extend(std::iter::repeat_n(
                    observations.samples.len(),
                    root.copies as usize,
                ));
                rows.push(Row {
                    features: sample.features,
                    prefix: sample.prefix,
                    policy_index: sample.index,
                    future: sample.future,
                    temporal: timeline.targets(),
                    phase: (2 * sample.index + 1) * 3 / (2 * total),
                });
            }
        }
        debug_assert!(observations.samples.is_empty());
        rows.reverse();
        sample_indices.reverse();
        let owner = record
            .ownership
            .as_ref()
            .map(|v| v.iter().map(|&x| x as i64).collect())
            .unwrap_or_else(|| vec![-1; sites]);
        Self {
            topology,
            outputs,
            owner,
            score_scale,
            terminal,
            policies: observations.policies,
            rows,
            sample_indices,
        }
    }

    pub fn samples(&self) -> impl DoubleEndedIterator<Item = Pick<'_>> + ExactSizeIterator {
        self.sample_indices.iter().map(|&i| Pick {
            game: self,
            row: &self.rows[i],
        })
    }
}

/// A batch borrows finalized records for the duration of the fit.
pub struct Pick<'a> {
    pub game: &'a GameRecord,
    pub row: &'a Row,
}

impl<'a> Pick<'a> {
    pub fn policy(&self, offset: usize) -> &'a Policy {
        self.game.policies.at(self.row.policy_index, offset)
    }
}
