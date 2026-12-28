//! Training-only objectives. A run stores the loss parameters. A network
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

/// A count shares KataGo's 0.15 reply-policy weight across the horizons.
/// Resolve once so the model only needs the length and the learner gets
/// one coefficient per offset, including for explicitly weighted runs.
fn future_action_weights<'de, D: serde::Deserializer<'de>>(
    input: D,
) -> std::result::Result<Vec<f64>, D::Error> {
    #[derive(Deserialize)]
    #[serde(untagged)]
    enum Horizons {
        Count(usize),
        Weights(Vec<f64>),
    }
    use serde::de::Error;
    const INVALID: &str =
        "futureActions needs a nonnegative count or a list of positive loss weights.";
    Ok(
        match Horizons::deserialize(input).map_err(|_| D::Error::custom(INVALID))? {
            Horizons::Count(0) => vec![],
            Horizons::Count(k) => {
                let mut weights = Vec::new();
                weights
                    .try_reserve_exact(k)
                    .map_err(|_| D::Error::custom("Cannot allocate futureActions weights."))?;
                weights.resize(k, 0.15 / k as f64);
                weights
            }
            Horizons::Weights(weights) => {
                if weights.iter().any(|w| !w.is_finite() || *w <= 0.) {
                    return Err(D::Error::custom(INVALID));
                }
                weights
            }
        },
    )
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
    #[serde(deserialize_with = "future_action_weights")]
    future_actions: Vec<f64>,
    future_position: Vec<Lookahead>,
    temporal_score: f64,
    short_score_error: f64,
    #[serde(rename = "scorePDF")]
    score_pdf: f64,
    #[serde(rename = "scoreCDF")]
    score_cdf: f64,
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
            score_pdf: 0.02,
            score_cdf: 0.02,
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
        let mut previous = 0;
        for target in &self.future_position {
            if target.plies <= previous || !target.weight.is_finite() || target.weight <= 0. {
                return Err("futurePosition needs increasing positive ply offsets and positive weights. Use [] to disable it.".into());
            }
            previous = target.plies;
        }
        for (key, weight) in [
            ("temporalScore", self.temporal_score),
            ("shortScoreError", self.short_score_error),
            ("scoreStdev", self.score_stdev),
            ("varianceTime", self.variance_time),
            ("shortValueError", self.short_value_error),
            ("scorePDF", self.score_pdf),
            ("scoreCDF", self.score_cdf),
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
pub struct AuxiliaryHeads {
    pub horizons: [f64; 3],
    pub temporal: bool,
    pub future_actions: usize,
    pub future_plies: Vec<usize>,
    pub temporal_score: bool,
    pub short_score_error: bool,
    pub score_distribution: bool,
    pub utility: bool,
    pub score_stdev: bool,
    pub variance_time: bool,
    pub short_value_error: bool,
}

impl AuxiliaryHeads {
    pub fn requested(w: &AuxiliaryTargets) -> Self {
        let temporal_score = w.temporal_score > 0.;
        let score_distribution = w.score_pdf > 0. || w.score_cdf > 0.;
        Self {
            horizons: default_horizons(),
            temporal: true,
            future_actions: w.future_actions.len(),
            future_plies: w.future_position.iter().map(|x| x.plies).collect(),
            temporal_score,
            short_score_error: temporal_score && w.short_score_error > 0.,
            score_distribution,
            utility: w.utility > 0.,
            score_stdev: score_distribution && w.score_stdev > 0.,
            variance_time: w.variance_time > 0.,
            short_value_error: w.short_value_error > 0.,
        }
    }

    pub fn resolve(
        settings: Option<&AuxiliaryTargets>,
        outputs: &OutputLayout,
        separate: bool,
        horizons: [f64; 3],
    ) -> Self {
        let mut heads = settings.map(Self::requested).unwrap_or_default();
        heads.horizons = horizons;
        heads.temporal = separate && !outputs.pairwise_ahead.is_empty();
        if outputs.scores.is_empty() {
            heads.temporal_score = false;
            heads.short_score_error = false;
            heads.score_distribution = false;
            heads.score_stdev = false;
        }
        heads.utility &= !outputs.utilities.is_empty();
        heads.variance_time &= !outputs.pairwise_ahead.is_empty();
        heads.short_value_error &= heads.temporal;
        heads
    }
}
