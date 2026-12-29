//! A draw, its record and the replay audit all use the same search plan.
//! Scheduling (how many games and which sources) is independent of search.
use crate::{
    ai::{selfplay::Exploration, utility::Options, Budget, Puct},
    Result,
};
use serde::{Deserialize, Serialize};

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase", deny_unknown_fields)]
pub enum SearchPlan {
    SelfPlay(SelfPlay),
    PairedMatch {
        opening: usize,
        budget: Limit,
        puct: Puct,
        utility: Options,
    },
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SelfPlay {
    pub visits: u32,
    pub cheap_visits: u32,
    pub cheap_probability: f64,
    pub opening: usize,
    pub puct: Puct,
    pub utility: Options,
    pub exploration: Exploration,
    pub sampling: Sampling,
}

impl SelfPlay {
    pub const DEFAULT_CHEAP_PROBABILITY: f64 = 0.75;

    pub fn default_cheap_visits(visits: u32) -> u32 {
        visits.min(100)
    }

    pub fn validate(&self) -> Result<()> {
        self.puct.validate()?;
        if self.cheap_visits == 0
            || self.cheap_visits > self.visits
            || !(0.0..=1.0).contains(&self.cheap_probability)
        {
            return Err("Invalid cheap search visits or probability.".into());
        }
        self.sampling.validate(self.visits)?;
        self.exploration.validate()
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Sampling {
    pub cheap_search_target_weight: f64,
    pub reduce_visits: bool,
    pub reduce_visits_threshold: f64,
    pub reduce_visits_threshold_lookback: usize,
    pub reduced_visits_min: u32,
    pub reduced_visits_weight: f64,
    pub policy_surprise_data_weight: f64,
    pub value_surprise_data_weight: f64,
    pub use_search_value_surprise: bool,
}

impl Sampling {
    pub fn new(cheap_visits: u32) -> Self {
        Self {
            cheap_search_target_weight: 0.,
            reduce_visits: true,
            reduce_visits_threshold: 0.9,
            reduce_visits_threshold_lookback: 3,
            reduced_visits_min: cheap_visits,
            reduced_visits_weight: 0.1,
            policy_surprise_data_weight: 0.5,
            value_surprise_data_weight: 0.1,
            use_search_value_surprise: false,
        }
    }

    fn validate(&self, visits: u32) -> Result<()> {
        if !(0.0..1.).contains(&self.reduce_visits_threshold)
            || self.reduce_visits_threshold_lookback == 0
            || !(1..=visits).contains(&self.reduced_visits_min)
        {
            return Err("Visit reduction requires a threshold in [0,1), a positive lookback and a minimum between 1 and the full visit budget.".into());
        }
        if !(0.0..=1.).contains(&self.cheap_search_target_weight)
            || !(0.0..=1.).contains(&self.reduced_visits_weight)
        {
            return Err("Cheap and reduced target weights must be in [0,1].".into());
        }
        let policy = self.policy_surprise_data_weight;
        let value = self.value_surprise_data_weight;
        if !(0.0..=1.).contains(&policy) || !(0.0..=1.).contains(&value) || policy + value > 1. {
            return Err(
                "Policy and value surprise weights must be nonnegative and sum to at most 1."
                    .into(),
            );
        }
        Ok(())
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Limit {
    Visits(u32),
    TimeMs(u64),
}

impl Limit {
    pub fn check_visits(self, visits: u32) -> Result<()> {
        if visits == 0 || matches!(self, Self::Visits(n) if n != visits) {
            return Err(format!(
                "Incorrect search budget. Expected {self:?}, got {visits} visits."
            ));
        }
        Ok(())
    }

    pub fn budget(self) -> Budget {
        match self {
            Self::Visits(n) => Budget::new(n, None),
            Self::TimeMs(ms) => Budget::new(u32::MAX, Some(ms)),
        }
    }
}

impl SearchPlan {
    pub fn utility(&self) -> &Options {
        match self {
            Self::SelfPlay(s) => &s.utility,
            Self::PairedMatch { utility, .. } => utility,
        }
    }

    pub fn puct(&self) -> Puct {
        match self {
            Self::SelfPlay(s) => s.puct,
            Self::PairedMatch { puct, .. } => *puct,
        }
    }

    pub fn paired(&self) -> bool {
        matches!(self, Self::PairedMatch { .. })
    }

    pub fn opening(&self) -> usize {
        match self {
            Self::SelfPlay(s) => s.opening,
            Self::PairedMatch { opening, .. } => *opening,
        }
    }

    pub fn validate(&self) -> Result<()> {
        match self {
            Self::SelfPlay(s) => s.validate(),
            Self::PairedMatch {
                budget: Limit::Visits(0) | Limit::TimeMs(0),
                ..
            } => Err("Match budgets must be positive.".into()),
            Self::PairedMatch { puct, .. } => puct.validate(),
        }
    }

    pub fn match_limit(&self) -> Result<Limit> {
        match self {
            Self::PairedMatch { budget, .. } => Ok(*budget),
            Self::SelfPlay(_) => Err("Expected a paired match.".into()),
        }
    }
}
