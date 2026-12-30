//! Finalized supervision. Each game owns its static inputs and final labels,
//! each trained decision owns its temporal targets, and each non-forced prefix
//! indexes the same sequence of search policies.
mod positions;
mod temporal;
use super::record::{Decision as SearchDecision, Record};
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
    decisions: Vec<Decision>,
    /// One index per sampled copy. Even highly surprising moves share all
    /// feature tensors, temporal targets and policies across their copies.
    sample_indices: Vec<usize>,
}

pub struct Decision {
    /// Identifies the move within this game, including games with several moves per ply.
    pub event: usize,
    pub rows: Box<[Row]>,
    pub future: Vec<Arc<[u64]>>,
    pub temporal: temporal::Targets,
    pub phase: usize,
}

impl Decision {
    pub fn weight(&self) -> f32 {
        1. / self.rows.len() as f32
    }
}

pub struct Row {
    pub features: Features,
    pub prefix: usize,
    pub(super) policy_index: usize,
}

/// Every legal action of a search, including actions with zero visits.
pub(super) type Policy = [(usize, f32)];

/// One slot per non-forced choice. Slots outside the requested windows
/// and slots without a search need no storage for legal actions.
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
    /// Multiple choices within a move share its temporal value targets.
    pub fn finish(
        record: &Record,
        terminal: Estimate,
        score_scale: f32,
        topology: StaticInputs,
        outputs: OutputBinding,
        observations: Observations,
        heads: &NetworkHeads,
    ) -> Self {
        let sites = topology.vertices();
        let mut timeline = temporal::Timeline::new(sites, &terminal, heads);
        let groups = observations.moves;
        let mut decisions = Vec::with_capacity(groups.len());
        let mut sample_indices = Vec::with_capacity(groups.len());
        let mut groups = groups.into_iter().enumerate().rev().peekable();
        let total = record.searches.iter().sum::<u64>() as usize;
        let mut turn = total;
        for (node, event) in record.events.iter().enumerate().rev() {
            // A match has no rows, and no earlier search can affect a
            // target once we have reached the first training decision.
            if groups.peek().is_none() {
                break;
            }
            let Some(
                decision @ SearchDecision::Search {
                    pairwise_ahead,
                    scores,
                    ..
                },
            ) = event.decision()
            else {
                continue;
            };
            turn -= 1;
            timeline.observe(pairwise_ahead, scores.as_deref());
            if let Some((index, sample)) = groups.next_if(|(_, sample)| sample.event == node) {
                sample_indices.extend(std::iter::repeat_n(index, decision.copies()));
                decisions.push(Decision {
                    event: node,
                    rows: sample.rows.into_boxed_slice(),
                    future: sample.future,
                    temporal: timeline.targets(),
                    // Center each decision in its third of the searched continuation.
                    phase: (2 * turn + 1) * 3 / (2 * total),
                });
            }
        }
        debug_assert!(groups.next().is_none());
        decisions.reverse();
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
            decisions,
            sample_indices,
        }
    }

    /// A saved draw addresses one copy in the complete game, even after eviction.
    pub fn sample(&self, index: usize) -> Option<Sample<'_>> {
        self.samples().nth(index)
    }

    pub fn samples(&self) -> impl DoubleEndedIterator<Item = Sample<'_>> + ExactSizeIterator {
        self.sample_indices.iter().map(|&i| Sample {
            game: self,
            decision: &self.decisions[i],
        })
    }
}

/// One sampled copy. All its prefixes share the same decision and game.
pub struct Sample<'a> {
    pub game: &'a GameRecord,
    pub decision: &'a Decision,
}

impl<'a> Sample<'a> {
    pub fn picks(self) -> impl ExactSizeIterator<Item = Pick<'a>> {
        self.decision.rows.iter().map(move |row| Pick {
            game: self.game,
            decision: self.decision,
            row,
        })
    }
}

/// A batch borrows finalized records for the duration of the fit.
pub struct Pick<'a> {
    pub game: &'a GameRecord,
    pub decision: &'a Decision,
    pub row: &'a Row,
}

impl<'a> Pick<'a> {
    pub fn policy(&self, offset: usize) -> &'a Policy {
        self.game.policies.at(self.row.policy_index, offset)
    }
}
