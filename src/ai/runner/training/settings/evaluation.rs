//! The evaluation schedule is independent of the source mix used for learning.
use super::Result;
use crate::ai::runner::{
    plan::{Limit, SearchPlan},
    recipes::Declaration,
};
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Evaluation {
    pub pairs: usize,
    pub pairs_by_source: Vec<usize>,
    pub reuse_openings: bool,
    pub visits: u32,
    pub ms: Option<u64>,
    pub opponents: BTreeMap<String, f64>,
    pub incumbent: f64,
    pub opening: usize,
    pub confidence_penalty: f64,
}

impl Evaluation {
    /// Each weight counts pairs assigned to this source in one evaluation cycle.
    pub fn sources(&self, sources: &[Declaration]) -> Result<Vec<Declaration>> {
        if self.pairs_by_source.len() != sources.len() {
            return Err("Expected one quota per evaluation source.".into());
        }
        Ok(sources
            .iter()
            .cloned()
            .zip(&self.pairs_by_source)
            .map(|(mut s, &n)| {
                s.weight = n;
                s
            })
            .collect())
    }

    pub fn plans(&self) -> impl Iterator<Item = SearchPlan> + '_ {
        std::iter::once(Limit::Visits(self.visits))
            .chain(self.ms.map(Limit::TimeMs))
            .map(|budget| SearchPlan::PairedMatch {
                opening: self.opening,
                budget,
            })
    }

    pub(super) fn validate(&mut self, n: usize) -> Result<()> {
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
