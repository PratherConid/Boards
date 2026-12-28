//! Training objectives. A run stores the loss parameters. A network
//! stores just the projections it needs, so changing weights alone need
//! not change the checkpoint layout.
use super::{ports::horizons, OutputLayout};
use crate::Result;
use serde::{Deserialize, Serialize};

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Lookahead {
    plies: usize,
    weight: f64,
}

#[derive(Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase", deny_unknown_fields)]
struct Huber {
    temporal_score: f64,
    short_score_error: f64,
    score_stdev: f64,
    variance_time: f64,
    short_value_error: f64,
}

impl Default for Huber {
    fn default() -> Self {
        Self {
            temporal_score: 12.,
            short_score_error: 100.,
            score_stdev: 10.,
            variance_time: 50.,
            short_value_error: 0.4,
        }
    }
}

#[derive(Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase", deny_unknown_fields)]
pub struct AuxiliaryTargets {
    future_actions: Vec<f64>,
    soft_policy: f64,
    soft_future_actions: Vec<f64>,
    future_position: Vec<Lookahead>,
    temporal_score: f64,
    short_score_error: f64,
    utility: f64,
    score_stdev: f64,
    variance_time: f64,
    short_value_error: f64,
    huber: Huber,
}

impl Default for AuxiliaryTargets {
    fn default() -> Self {
        Self {
            future_actions: vec![],
            soft_policy: 0.,
            soft_future_actions: vec![],
            future_position: vec![
                Lookahead {
                    plies: 8,
                    weight: 0.25,
                },
                Lookahead {
                    plies: 32,
                    weight: 0.0625,
                },
            ],
            temporal_score: 0.0004,
            short_score_error: 0.00002,
            utility: 0.,
            score_stdev: 0.001,
            variance_time: 0.0003,
            short_value_error: 2.,
            huber: Huber::default(),
        }
    }
}

impl AuxiliaryTargets {
    pub fn validate(&self) -> Result<()> {
        for (key, weights) in [
            ("futureActions", &self.future_actions),
            ("softFutureActions", &self.soft_future_actions),
        ] {
            if weights.iter().any(|w| !w.is_finite() || *w <= 0.) {
                return Err(format!("auxiliaryTargets.{key} requires positive finite weights. Use [] to disable it."));
            }
        }
        let mut previous = 0;
        for target in &self.future_position {
            if target.plies <= previous || !target.weight.is_finite() || target.weight <= 0. {
                return Err("futurePosition needs increasing positive ply offsets and positive weights. Use [] to disable it.".into());
            }
            previous = target.plies;
        }
        for (key, weight) in [
            ("softPolicy", self.soft_policy),
            ("temporalScore", self.temporal_score),
            ("shortScoreError", self.short_score_error),
            ("scoreStdev", self.score_stdev),
            ("varianceTime", self.variance_time),
            ("shortValueError", self.short_value_error),
            ("utility", self.utility),
        ] {
            if !weight.is_finite() || weight < 0. {
                return Err(format!(
                    "auxiliaryTargets.{key} must be finite and nonnegative."
                ));
            }
        }
        for (key, delta) in [
            ("temporalScore", self.huber.temporal_score),
            ("shortScoreError", self.huber.short_score_error),
            ("scoreStdev", self.huber.score_stdev),
            ("varianceTime", self.huber.variance_time),
            ("shortValueError", self.huber.short_value_error),
        ] {
            if !delta.is_finite() || delta <= 0. {
                return Err(format!(
                    "auxiliaryTargets.huber.{key} must be finite and positive."
                ));
            }
        }
        Ok(())
    }
}

pub fn default_horizons() -> [f64; 3] {
    std::array::from_fn(|i| horizons()[i].1)
}

/// Select the same heads for replay, the wire layout and the neural network.
#[derive(Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct NetworkHeads {
    pub horizons: [f64; 3],
    pub temporal: bool,
    pub future_actions: usize,
    pub soft_policy: bool,
    pub soft_future_actions: usize,
    pub future_plies: Vec<usize>,
    pub temporal_score: bool,
    pub short_score_error: bool,
    pub scalar_score: bool,
    pub score_distribution: bool,
    pub utility: bool,
    pub score_stdev: bool,
    pub variance_time: bool,
    pub short_value_error: bool,
}

impl NetworkHeads {
    /// Ordinary and softened heads share a sequence of search policies.
    pub fn future_action_count(&self) -> usize {
        self.future_actions.max(self.soft_future_actions)
    }

    /// Standalone replay only needs the labels derivable from a record.
    pub fn for_replay() -> Self {
        Self {
            horizons: default_horizons(),
            temporal: true,
            ..Self::auxiliary(&AuxiliaryTargets::default())
        }
    }

    pub fn auxiliary(w: &AuxiliaryTargets) -> Self {
        Self {
            future_actions: w.future_actions.len(),
            soft_policy: w.soft_policy > 0.,
            soft_future_actions: w.soft_future_actions.len(),
            future_plies: w.future_position.iter().map(|x| x.plies).collect(),
            temporal_score: w.temporal_score > 0.,
            short_score_error: w.short_score_error > 0.,
            utility: w.utility > 0.,
            score_stdev: w.score_stdev > 0.,
            variance_time: w.variance_time > 0.,
            short_value_error: w.short_value_error > 0.,
            ..Self::default()
        }
    }

    pub fn for_outputs(mut self, outputs: &OutputLayout) -> Self {
        let scored = !outputs.scores.is_empty();
        self.scalar_score &= scored;
        self.score_distribution &= scored;
        self.score_stdev &= self.score_distribution;
        self.temporal_score &= scored;
        self.short_score_error &= self.temporal_score;
        self.temporal &= !outputs.pairwise_ahead.is_empty();
        self.utility &= !outputs.utilities.is_empty();
        self.variance_time &= !outputs.pairwise_ahead.is_empty();
        self.short_value_error &= self.temporal;
        self
    }
}
