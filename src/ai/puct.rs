//! PUCT belongs to a search, independent of which evaluator supplies its priors.
use crate::Result;
use serde::{Deserialize, Serialize};

/// Which alternatives compete in a single PUCT selection.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
#[cfg_attr(feature = "view-types", derive(ts_rs::TS))]
#[cfg_attr(
    all(feature = "training", not(target_arch = "wasm32")),
    derive(clap::ValueEnum)
)]
pub enum PuctMode {
    /// Compare paths of consecutive decisions by the same seat.
    Flat,
    /// Compare the immediate actions at each decision independently.
    Sequential,
}

#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase", deny_unknown_fields)]
#[cfg_attr(feature = "view-types", derive(ts_rs::TS))]
pub struct Puct {
    pub mode: PuctMode,
    pub coefficient: f64,
    pub log_growth_coeff: f64,
    pub log_growth_base: f64,
    pub fpu_reduction: f64,
    pub root_fpu_reduction: f64,
    pub fpu_parent_weight_pow: f64,
}

impl Default for Puct {
    fn default() -> Self {
        Self::PLAY
    }
}

impl Puct {
    /// Interactive play and paired matches both use these defaults.
    pub const PLAY: Self = Self {
        mode: PuctMode::Sequential,
        coefficient: 1.0,
        log_growth_coeff: 0.45,
        log_growth_base: 500.,
        fpu_reduction: 0.2,
        root_fpu_reduction: 0.1,
        fpu_parent_weight_pow: 2.,
    };

    /// Cheap searches use the interior reduction at the root as well.
    #[cfg(all(feature = "training", not(target_arch = "wasm32")))]
    pub const SELF_PLAY: Self = Self {
        coefficient: 1.1,
        log_growth_coeff: 0.,
        root_fpu_reduction: 0.,
        ..Self::PLAY
    };

    pub fn validate(&self) -> Result<()> {
        if !self.log_growth_base.is_finite() || self.log_growth_base <= 0. {
            return Err("PUCT log growth base must be finite and positive.".into());
        }
        if [
            self.coefficient,
            self.log_growth_coeff,
            self.fpu_reduction,
            self.root_fpu_reduction,
            self.fpu_parent_weight_pow,
        ]
        .iter()
        .any(|n| !n.is_finite() || *n < 0.)
        {
            return Err(
                "PUCT coefficients, FPU reductions and exponent must be finite and nonnegative."
                    .into(),
            );
        }
        if !self.scale(u32::MAX).is_finite() {
            return Err("PUCT exploration scale overflows.".into());
        }
        Ok(())
    }

    /// Count each simulation leaving the decision once, including visits
    /// that only revealed more alternatives in the same bandit.
    pub fn scale(&self, visits: u32) -> f64 {
        let n = f64::from(visits);
        let mut c = self.coefficient;
        if self.log_growth_coeff != 0. {
            c += self.log_growth_coeff * libm::log1p(n / self.log_growth_base);
        }
        c * (n + 0.01).sqrt()
    }

    pub fn score(scale: f64, prior: f64, mean: f64, visits: u32) -> f64 {
        mean + scale * prior / (1. + f64::from(visits))
    }

    /// Invert the same score at the reference candidate's final value.
    #[cfg(all(feature = "training", not(target_arch = "wasm32")))]
    pub fn retained_visits(scale: f64, prior: f64, mean: f64, visits: u32, reference: f64) -> u32 {
        if mean >= reference {
            return visits;
        }
        (scale * prior / (reference - mean) - 1.)
            .clamp(0., f64::from(visits))
            .ceil() as u32
    }

    pub fn first_play(&self, own: f64, mean: f64, mass: f64, use_root_fpu: bool) -> f64 {
        let weight = if self.fpu_parent_weight_pow == 2. {
            mass * mass
        } else {
            libm::pow(mass, self.fpu_parent_weight_pow)
        }
        .min(1.);
        let reduction = if use_root_fpu {
            self.root_fpu_reduction
        } else {
            self.fpu_reduction
        };
        weight * mean + (1. - weight) * own - reduction * mass.sqrt()
    }
}

#[test]
fn exploration_and_first_play_urgency() {
    let play = Puct::PLAY;
    assert_eq!(play.scale(0), 0.1);
    let at_base = (1. + 0.45 * std::f64::consts::LN_2) * 500.01_f64.sqrt();
    assert!((play.scale(500) - at_base).abs() < 1e-12);
    // A quarter of the prior visited gives the search mean 1/16 weight.
    assert!((play.first_play(0.2, 0.6, 0.25, true) - 0.175).abs() < 1e-12);
    assert!((play.first_play(0.2, 0.6, 0.25, false) - 0.125).abs() < 1e-12);
    let tuned = Puct {
        log_growth_base: 50.,
        log_growth_coeff: 0.9,
        fpu_parent_weight_pow: 1.,
        ..play
    };
    assert!((tuned.scale(50) / 50.01_f64.sqrt() - 1. - 0.9 * std::f64::consts::LN_2).abs() < 1e-12);
    assert!((tuned.first_play(0.2, 0.6, 0.25, true) - 0.25).abs() < 1e-12);
}
