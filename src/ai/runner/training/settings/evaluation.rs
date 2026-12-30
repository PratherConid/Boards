//! The evaluation schedule is independent of the source mix used for learning.
use super::{Declaration, Result};
use crate::ai::runner::plan::{Limit, SearchPlan};
use crate::ai::Puct;
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Evaluation {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub sources: Option<Vec<Declaration>>,
    pub pairs: usize,
    pub pairs_by_source: Vec<usize>,
    pub reuse_openings: bool,
    pub visits: u32,
    pub puct: Puct,
    pub utility: crate::ai::utility::Options,
    pub ms: Option<u64>,
    pub opponents: BTreeMap<String, f64>,
    pub incumbent: f64,
    pub opening: usize,
    pub confidence_penalty: f64,
}

impl Evaluation {
    pub fn plans(&self) -> impl Iterator<Item = SearchPlan> + '_ {
        std::iter::once(Limit::Visits(self.visits))
            .chain(self.ms.map(Limit::TimeMs))
            .map(|budget| SearchPlan::PairedMatch {
                opening: self.opening,
                budget,
                puct: self.puct,
                utility: self.utility.clone(),
            })
    }

    pub(super) fn validate(&mut self, training_sources: usize) -> Result<()> {
        let n = self.sources.as_ref().map_or(training_sources, Vec::len);
        if n == 0 {
            return Err("evaluation.sources must contain at least one two-seat source.".into());
        }
        if self.pairs_by_source.is_empty() {
            self.pairs_by_source = (0..n)
                .map(|i| self.pairs / n + usize::from(i < self.pairs % n))
                .collect();
        }
        if self.pairs_by_source.len() != n
            || self.pairs_by_source.contains(&0)
            || self
                .pairs_by_source
                .iter()
                .copied()
                .try_fold(0usize, usize::checked_add)
                != Some(self.pairs)
            || self.pairs.checked_mul(2).is_none()
        {
            return Err(
                "Allocate at least one pair per source and a total of evaluation.pairs.".into(),
            );
        }
        for plan in self.plans() {
            plan.validate()?;
        }
        if self.confidence_penalty < 0.
            || self.confidence_penalty > 0. && self.pairs < 2
            || self.opponents.is_empty()
            || !self
                .opponents
                .values()
                .chain([&self.incumbent])
                .all(|v| (0.0..=1.).contains(v))
        {
            return Err("Invalid match budget, promotion threshold or confidence penalty.".into());
        }
        Ok(())
    }
}
