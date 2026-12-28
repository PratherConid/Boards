//! Finalized supervision. Each game owns its static inputs and final labels,
//! each trained decision owns its temporal targets, and each non-forced prefix
//! owns just its observation and sparse policy.
use super::record::{Decision as SearchDecision, Record};
use crate::ai::{tensors::StaticInputs, Estimate, Features};

pub struct GameRecord {
    pub topology: StaticInputs,
    pub owner: Vec<i64>,
    pub score_scale: f32,
    /// Final comparisons, utilities and scores are always in fixed seat order.
    pub terminal: Estimate,
    decisions: Vec<Decision>,
    /// One index per sampled copy. Even highly surprising moves share all
    /// feature tensors, temporal targets and policies across their copies.
    sample_indices: Vec<usize>,
}

pub struct Decision {
    /// Identifies the move within this game, including games with several moves per ply.
    pub event: usize,
    pub rows: Box<[Row]>,
    pub temporal: Box<[f32]>,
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
    pub policy: Box<[(usize, f32)]>,
}

pub(super) struct Horizon {
    now: f64,
    future: Vec<f64>,
}

impl Horizon {
    pub(super) fn new(sites: usize, coefficient: f64, terminal: &[f32]) -> Self {
        Self {
            now: 1. / (1. + sites as f64 * coefficient),
            future: terminal.iter().copied().map(f64::from).collect(),
        }
    }

    /// Walk backward from the final result, one completed search at a time.
    pub(super) fn observe(&mut self, values: &[f32]) -> &[f64] {
        debug_assert_eq!(self.future.len(), values.len());
        for (target, &value) in self.future.iter_mut().zip(values) {
            *target += self.now * (f64::from(value) - *target);
        }
        &self.future
    }
}

impl GameRecord {
    /// One reverse pass over searched decisions, including cheap searches.
    /// A rule event or a second action in a move never advances a horizon.
    pub fn finish(
        record: &Record,
        terminal: Estimate,
        score_scale: f32,
        topology: StaticInputs,
        groups: Vec<(usize, Vec<Row>)>,
    ) -> Self {
        let sites = topology.vertices();
        let mut horizons: Vec<_> = crate::ai::ports::horizons()
            .iter()
            .map(|(_, k)| Horizon::new(sites, *k, &terminal.pairwise_ahead))
            .collect();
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
            let Some(decision @ SearchDecision::Search { pairwise_ahead, .. }) = event.decision()
            else {
                continue;
            };
            turn -= 1;
            for h in &mut horizons {
                h.observe(pairwise_ahead);
            }
            if let Some((index, (_, rows))) = groups.next_if(|(_, (event, _))| *event == node) {
                sample_indices.extend(std::iter::repeat_n(index, decision.copies()));
                let temporal = horizons
                    .iter()
                    .flat_map(|h| &h.future)
                    .map(|&v| v as f32)
                    .collect();
                decisions.push(Decision {
                    event: node,
                    rows: rows.into_boxed_slice(),
                    temporal,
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
            owner,
            score_scale,
            terminal,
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
