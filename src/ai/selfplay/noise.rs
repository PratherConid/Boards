//! Full-search root priors. Temper first, then mix one Dirichlet draw over
//! the legal choices. All randomness belongs to this decision's noise stream.
use super::Exploration;
use crate::{ai::tree::Edge, game::Sampler};

/// Marsaglia and Tsang's gamma sampler in log space. Boost shapes below one
/// by sampling Gamma(a+1) and multiplying by U^(1/a). On a large board most
/// shapes are small and individual samples can underflow before normalization.
fn log_gamma(shape: f64, rng: &mut Sampler) -> f64 {
    let (a, correction) = if shape < 1. {
        (shape + 1., libm::log(1. - rng.fraction()) / shape)
    } else {
        (shape, 0.)
    };
    let d = a - 1. / 3.;
    let c = 1. / (3. * d.sqrt());
    loop {
        let x = (-2. * libm::log(1. - rng.fraction())).sqrt()
            * libm::cos(std::f64::consts::TAU * rng.fraction());
        let v = 1. + c * x;
        if v <= 0. {
            continue;
        }
        let v = v * v * v;
        let u = 1. - rng.fraction();
        if u < 1. - 0.0331 * x.powi(4) || libm::log(u) < 0.5 * x * x + d * (1. - v + libm::log(v)) {
            return libm::log(d) + libm::log(v) + correction;
        }
    }
}

/// Half the concentration is uniform. Distribute the rest in proportion
/// to the positive deviations of clipped log probabilities (KataGo).
fn proportions(edges: &[Edge]) -> Vec<f64> {
    let mut logs: Vec<_> = edges
        .iter()
        .map(|e| libm::log((e.prior as f64).min(0.01) + 1e-20))
        .collect();
    let uniform = 1. / logs.len() as f64;
    let mean = logs.iter().sum::<f64>() * uniform;
    for x in &mut logs {
        *x = (*x - mean).max(0.);
    }
    let sum = logs.iter().sum::<f64>();
    for x in &mut logs {
        *x = if sum > 0. {
            0.5 * (uniform + *x / sum)
        } else {
            uniform
        };
    }
    logs
}

pub(super) fn prepare(edges: &mut [Edge], temperature: f64, cfg: &Exploration, rng: &mut Sampler) {
    if edges.len() < 2 {
        return;
    }
    if temperature != 1. {
        let max = edges.iter().map(|e| e.prior).fold(0., f32::max);
        let mut sum = 0.;
        for e in &mut *edges {
            e.prior = libm::pow(e.prior as f64 / max as f64, 1. / temperature) as f32;
            sum += e.prior as f64;
        }
        for e in &mut *edges {
            e.prior = (e.prior as f64 / sum) as f32;
        }
    }
    let weight = cfg.root_noise_weight;
    if weight == 0. {
        return;
    }
    let mut draw = proportions(edges);
    let mut max = f64::NEG_INFINITY;
    for x in &mut draw {
        *x = log_gamma(*x * cfg.root_noise_concentration, rng);
        max = max.max(*x);
    }
    if !max.is_finite() {
        return;
    }
    let mut sum = 0.;
    for x in &mut draw {
        *x = libm::exp(*x - max);
        sum += *x;
    }
    for (e, x) in edges.iter_mut().zip(draw) {
        e.prior = ((1. - weight) * e.prior as f64 + weight * x / sum) as f32;
    }
}
