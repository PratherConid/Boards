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
    pub decisions: Vec<Decision>,
}

pub struct Decision {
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
        terminal: Estimate,
        score_scale: f32,
        topology: StaticInputs,
        groups: Vec<(usize, Vec<Row>)>,
    ) -> Self {
        let sites = topology.vertices();
        let mut horizons: Vec<_> = crate::ai::ports::horizons()
            .iter()
            .map(|(_, k)| Horizon {
                now: 1. / (1. + sites as f64 * k),
                future: terminal
                    .pairwise_ahead
                    .iter()
                    .copied()
                    .map(f64::from)
                    .collect(),
            })
            .collect();
        let mut decisions = Vec::with_capacity(groups.len());
        let mut groups = groups.into_iter().rev().peekable();
        let total = record.searches.iter().sum::<u64>() as usize;
        let mut turn = total;
        for (node, event) in record.events.iter().enumerate().rev() {
            // A match has no rows, and no earlier search can affect a
            // target once we have reached the first training decision.
            if groups.peek().is_none() {
                break;
            }
            let Some(SearchDecision::Search { pairwise_ahead, .. }) =
                event.trace.as_ref().map(|t| &t.decision)
            else {
                continue;
            };
            turn -= 1;
            for h in &mut horizons {
                h.observe(pairwise_ahead);
            }
            if let Some((_, rows)) = groups.next_if(|(index, _)| *index == node) {
                let temporal = horizons
                    .iter()
                    .flat_map(|h| &h.future)
                    .map(|&v| v as f32)
                    .collect();
                decisions.push(Decision {
                    rows: rows.into_boxed_slice(),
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
            score_scale,
            terminal,
            decisions,
        }
    }

    /// A decision is sampled as a whole, even when its prefixes occupy
    /// several rows. Only these indices are copied into the minibatch.
    pub fn picks<'a>(&'a self, decision: usize) -> impl ExactSizeIterator<Item = Pick<'a>> + 'a {
        (0..self.decisions[decision].rows.len()).map(move |row| Pick {
            game: self,
            decision,
            row,
        })
    }
}

/// A batch borrows finalized records for the duration of the fit.
pub struct Pick<'a> {
    pub game: &'a GameRecord,
    decision: usize,
    row: usize,
}

impl Pick<'_> {
    pub fn starts_decision(&self) -> bool {
        self.row == 0
    }

    pub fn decision(&self) -> &Decision {
        &self.game.decisions[self.decision]
    }

    pub fn row(&self) -> &Row {
        &self.decision().rows[self.row]
    }
}
