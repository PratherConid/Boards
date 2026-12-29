//! The score curve belongs to one search. It is fixed before the first backup.
use crate::{
    ai::{pairwise, ScoreForecast},
    Result,
};
use serde::{Deserialize, Serialize};
use std::{cell::OnceCell, f64::consts::FRAC_2_PI};

#[derive(Clone, Copy, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "view-types", derive(ts_rs::TS))]
#[serde(rename_all = "camelCase", default, deny_unknown_fields)]
pub struct GoSearchUtility {
    pub dynamic_score_fraction: f64,
    pub dynamic_center_zero_weight: f64,
    pub dynamic_center_scale: f64,
}

impl Default for GoSearchUtility {
    fn default() -> Self {
        Self {
            dynamic_score_fraction: 0.,
            dynamic_center_zero_weight: 0.2,
            dynamic_center_scale: 0.75,
        }
    }
}

impl GoSearchUtility {
    pub fn validate(&self) -> Result<()> {
        if !(0.0..=1.).contains(&self.dynamic_score_fraction)
            || !(0.0..=1.).contains(&self.dynamic_center_zero_weight)
        {
            return Err(
                "dynamicScoreFraction and dynamicCenterZeroWeight must be in [0, 1].".into(),
            );
        }
        if !self.dynamic_center_scale.is_finite() || self.dynamic_center_scale <= 0. {
            return Err("dynamicCenterScale must be finite and positive.".into());
        }
        Ok(())
    }
}

struct Dynamic {
    centers: Vec<f64>,
    scale: f64,
    fraction: f64,
}

pub(super) struct ScoreCurve {
    side: f64,
    dynamic: Option<Dynamic>,
    // Only neural forecasts use bins. Static projection shares one row across pairs.
    weights: OnceCell<Vec<f64>>,
}

fn bin(index: usize, bins: usize) -> f64 {
    index as f64 - (bins - 1) as f64 / 2.
}

pub(super) fn margin_bins(margins: &[f32], pairs: usize) -> Result<usize> {
    if pairs == 0 && margins.is_empty() {
        return Ok(0);
    }
    if pairs == 0 || margins.is_empty() || !margins.len().is_multiple_of(pairs) {
        return Err("Go needs a score margin distribution for each pair.".into());
    }
    Ok(margins.len() / pairs)
}

impl ScoreCurve {
    pub fn uncentered(vertices: usize) -> Self {
        Self {
            side: (vertices as f64).sqrt(),
            dynamic: None,
            weights: OnceCell::new(),
        }
    }

    pub fn centered(
        mut self,
        seats: usize,
        settings: &GoSearchUtility,
        root: &ScoreForecast,
    ) -> Result<Self> {
        let scale = settings.dynamic_center_scale * self.side;
        let center = |mean: f64| {
            (mean * (1. - settings.dynamic_center_zero_weight)).clamp(mean - scale, mean + scale)
        };
        let centers = match root {
            ScoreForecast::Predicted { margins, .. } => {
                let bins = margin_bins(margins, pairwise::count(seats))?;
                margins
                    .chunks_exact(bins)
                    .map(|row| {
                        let mean = row
                            .iter()
                            .enumerate()
                            .map(|(b, &p)| f64::from(p) * bin(b, bins))
                            .sum();
                        center(mean)
                    })
                    .collect()
            }
            ScoreForecast::Position(points) if points.len() == seats => pairwise::pairs(seats)
                .map(|(a, b)| center(points[a] - points[b]))
                .collect(),
            // The uniform opening teacher deliberately makes no score prediction.
            ScoreForecast::Neutral => return Ok(self),
            _ => return Err("Score centering requires a root score forecast.".into()),
        };
        self.dynamic = Some(Dynamic {
            centers,
            scale,
            fraction: settings.dynamic_score_fraction,
        });
        Ok(self)
    }

    /// Exact margins, including terminal margins outside the model's bin range.
    pub fn value(&self, pair: usize, d: f64) -> f64 {
        let fixed = FRAC_2_PI * libm::atan(d / (2. * self.side));
        let Some(dynamic) = &self.dynamic else {
            return fixed;
        };
        let relative = FRAC_2_PI * libm::atan((d - dynamic.centers[pair]) / dynamic.scale);
        (1. - dynamic.fraction) * fixed + dynamic.fraction * relative
    }

    /// Integrate the curve over each leaf's distribution. The mean margin
    /// sets a center at the root and never substitutes for this expectation.
    pub fn expected(&self, pair: usize, margins: &[f32], bins: usize) -> f64 {
        let weights = self.weights.get_or_init(|| {
            let rows = self.dynamic.as_ref().map_or(1, |s| s.centers.len());
            (0..rows)
                .flat_map(|i| (0..bins).map(move |b| self.value(i, bin(b, bins))))
                .collect()
        });
        let offset = if self.dynamic.is_some() {
            pair * bins
        } else {
            0
        };
        margins[pair * bins..(pair + 1) * bins]
            .iter()
            .zip(&weights[offset..offset + bins])
            .map(|(&p, &value)| f64::from(p) * value)
            .sum()
    }
}
