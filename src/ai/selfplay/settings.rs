//! The standalone runner and Python trainer expand the same experiment defaults.
use crate::Result;
use serde::{Deserialize, Serialize};

#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Exploration {
    pub root_noise_weight: f64,
    pub root_noise_concentration: f64,
    pub forced_playouts: f64,
    pub root_temperature_early: f64,
    pub root_temperature: f64,
    pub move_temperature_early: f64,
    pub move_temperature: f64,
}

impl Default for Exploration {
    fn default() -> Self {
        serde_json::from_str(include_str!("defaults.json")).expect("Invalid self-play defaults")
    }
}

impl Exploration {
    pub fn validate(&self) -> Result<()> {
        if !(0.0..=1.).contains(&self.root_noise_weight)
            || !self.root_noise_concentration.is_finite()
            || self.root_noise_concentration <= 0.
            || !self.forced_playouts.is_finite()
            || self.forced_playouts < 0.
        {
            return Err("Expected root noise weight in [0,1], positive total concentration and nonnegative forced playouts.".into());
        }
        if [self.root_temperature, self.root_temperature_early]
            .iter()
            .any(|t| !t.is_finite() || *t <= 0.)
            || [self.move_temperature, self.move_temperature_early]
                .iter()
                .any(|t| !t.is_finite() || *t < 0.)
        {
            return Err(
                "Expected positive root temperatures and nonnegative move temperatures.".into(),
            );
        }
        Ok(())
    }

    /// The reference half-life of 19 moves on 19×19 scales with √area.
    pub fn temperatures(&self, ply: usize, sites: usize) -> (f64, f64) {
        let early = libm::exp2(-(ply as f64) / (sites.max(1) as f64).sqrt());
        let blend = |start: f64, end: f64| early * start + (1. - early) * end;
        (
            blend(self.root_temperature_early, self.root_temperature),
            blend(self.move_temperature_early, self.move_temperature),
        )
    }
}
