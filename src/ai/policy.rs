//! Resolved once per registration. A saved match carries its own parameters.
use serde::{Deserialize, Serialize};

#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Policy {
    pub puct: f32,
    pub urgency: f32,
    pub adaptive: bool,
    pub prior_deviation: f32,
    pub prior_weight: f32,
    pub minimum_scale: f32,
    pub forced_visits: f32,
    pub noise: f32,
    pub sampling_divisor: usize,
}

impl Default for Policy {
    fn default() -> Self {
        Self {
            puct: 1.5,
            urgency: 0.18,
            adaptive: false,
            prior_deviation: 0.4,
            prior_weight: 2.,
            minimum_scale: 0.15,
            forced_visits: 2.,
            noise: 0.2,
            sampling_divisor: 2,
        }
    }
}

impl Policy {
    pub fn adaptive() -> Self {
        Self {
            adaptive: true,
            ..Self::default()
        }
    }

    pub fn scale(&self, visits: u32, deviations: Option<f32>) -> f32 {
        let base = self.puct * ((visits + 1) as f32).sqrt();
        let Some(sum) = deviations.filter(|_| visits > 1) else {
            return base;
        };
        let prior = self.prior_weight * self.prior_deviation.powi(2);
        let deviation = ((prior + sum) / ((visits - 1) as f32 + self.prior_weight)).sqrt();
        base * (self.minimum_scale + (1. - self.minimum_scale) * (deviation / self.prior_deviation))
    }

    #[cfg(all(feature = "training", not(target_arch = "wasm32")))]
    pub fn sample(&self, ply: usize, sites: usize) -> bool {
        sites
            .checked_div(self.sampling_divisor)
            .is_some_and(|end| ply < end)
    }
}
