//! A draw, its record and the replay audit all use the same search plan.
//! Scheduling (how many games and which sources) is independent of search.
use crate::{
    ai::{selfplay::Exploration, Budget, Puct},
    Result,
};
use serde::{Deserialize, Serialize};

#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase", deny_unknown_fields)]
pub enum SearchPlan {
    SelfPlay(SelfPlay),
    PairedMatch {
        opening: usize,
        budget: Limit,
        puct: Puct,
    },
}

#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SelfPlay {
    pub visits: u32,
    pub cheap_visits: u32,
    pub cheap_probability: f64,
    pub opening: usize,
    pub puct: Puct,
    pub exploration: Exploration,
}

impl SelfPlay {
    pub const DEFAULT_CHEAP_PROBABILITY: f64 = 0.75;

    pub fn default_cheap_visits(visits: u32) -> u32 {
        visits.min(100)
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
    pub fn puct(self) -> Puct {
        match self {
            Self::SelfPlay(s) => s.puct,
            Self::PairedMatch { puct, .. } => puct,
        }
    }

    pub fn paired(self) -> bool {
        matches!(self, Self::PairedMatch { .. })
    }

    pub fn opening(self) -> usize {
        match self {
            Self::SelfPlay(s) => s.opening,
            Self::PairedMatch { opening, .. } => opening,
        }
    }

    pub fn validate(self) -> Result<()> {
        self.puct().validate()?;
        match self {
            Self::SelfPlay(s) => {
                if s.cheap_visits == 0
                    || s.cheap_visits > s.visits
                    || !(0.0..=1.0).contains(&s.cheap_probability)
                {
                    return Err("Invalid cheap search visits or probability.".into());
                }
                s.exploration.validate()
            }
            Self::PairedMatch {
                budget: Limit::Visits(0) | Limit::TimeMs(0),
                ..
            } => Err("Match budgets must be positive.".into()),
            Self::PairedMatch { .. } => Ok(()),
        }
    }

    pub fn limit(self, full: bool) -> Result<Limit> {
        match self {
            Self::SelfPlay(s) if full && s.cheap_probability < 1. => Ok(Limit::Visits(s.visits)),
            Self::SelfPlay(s) if !full && s.cheap_probability > 0. => {
                Ok(Limit::Visits(s.cheap_visits))
            }
            Self::PairedMatch { budget, .. } if full => Ok(budget),
            _ => Err("Search mode disagrees with the plan.".into()),
        }
    }
}
