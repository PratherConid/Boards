//! A bound is sampled once for each fresh game, after board construction.
//! Only the resulting absolute limit belongs to the rules and trajectory.
use super::{ConfigGenerator, Draw, Generator, Limit, Resolve, Result};
use crate::{
    ai::{
        generation::{
            coverage::{number, partition, Coverage},
            first_index, templates_mut,
        },
        matching::Number,
    },
    go::config::MAX_LIMIT,
};
use serde::Deserialize;
use serde_json::{json, Value};
use std::{convert::Infallible, ops::RangeInclusive};

#[derive(Default, Deserialize)]
#[serde(default, rename_all = "camelCase", deny_unknown_fields)]
pub(in crate::go) struct MoveBounds {
    pub max_plies: Limit,
    pub ply_bound_by_num_node: Option<Generator<f64>>,
}

impl Resolve for MoveBounds {
    type Output = (Option<u64>, Option<f64>);
    type Range = Infallible;

    fn resolve(&self, draw: &mut Draw<'_>) -> Self::Output {
        let absolute = draw.field("maxPlies", &self.max_plies);
        let factor = self
            .ply_bound_by_num_node
            .as_ref()
            .map(|g| draw.field("plyBoundByNumNode", g));
        (absolute, factor)
    }
}

pub(super) fn resolve(absolute: Option<u64>, factor: f64, nodes: usize) -> Result<u64> {
    let limit = scaled(absolute, factor, nodes as u64);
    if limit > MAX_LIMIT {
        return Err("plyBoundByNumNode produces a ply limit above the safe integer range.".into());
    }
    Ok(limit)
}

fn scaled(absolute: Option<u64>, factor: f64, nodes: u64) -> u64 {
    let scaled = (factor * nodes as f64).floor() as u64;
    absolute.map_or(scaled, |cap| cap.min(scaled))
}

impl MoveBounds {
    pub(in crate::go) fn coverage(
        &self,
        ms: &[&Number<u64, Option<u64>>],
        sizes: &RangeInclusive<u64>,
    ) -> Coverage {
        let Some(factor) = &self.ply_bound_by_num_node else {
            return number(&self.max_plies, ms);
        };
        let (start, end) = (*sizes.start(), *sizes.end());
        let (lo, hi) = factor.bounds();
        let (first, last) = self.max_plies.bounds();
        // Null is unlimited. The minimum of two independent caps can be
        // any value of either cap up to the smaller of their two maxima.
        // Option orders null first, so its presence removes the absolute ceiling.
        let ceiling = if first.is_none() { None } else { last };
        let top = scaled(ceiling, hi, end);
        let absolute = |n| self.max_plies.first_at_least(Some(n)).flatten();
        let low = scaled(absolute(0), lo, start);
        partition(ms, Some(low), |x, strict| {
            let x = x?.checked_add(u64::from(strict))?;
            if x > top {
                return None;
            }
            let mut best = absolute(x).unwrap_or(top).min(top);
            if best > x {
                let first_size = |k| first_index(start, end, |n| scaled(None, k, n) >= x);
                match factor {
                    Generator::Fixed(k) => best = best.min(scaled(None, *k, first_size(*k)?)),
                    Generator::WeightedChoice { values, .. } => {
                        for &k in values {
                            if let Some(n) = first_size(k) {
                                best = best.min(scaled(None, k, n));
                            }
                        }
                    }
                    Generator::Range(range) => {
                        // A larger board can only improve the minimum if a
                        // smaller multiplier becomes eligible. Jump to it.
                        let mut next = first_size(hi);
                        while let Some(n) = next {
                            let (value, smaller) =
                                range.first_rounded(x, |k| scaled(None, k, n))?;
                            best = best.min(value);
                            if best == x {
                                break;
                            }
                            next = smaller.and_then(first_size);
                        }
                    }
                }
            }
            Some(Some(best))
        })
    }
}

impl ConfigGenerator {
    /// Change the declaration so a new run saves exactly what replay will draw.
    /// The absolute limit and each template's weight stay intact.
    pub(crate) fn set_ply_bound(source: &mut Value, min: f64, max: f64) -> Result<()> {
        if source["game"] != "go" {
            return Err("--ply-bound-by-num-node requires a Go generator.".into());
        }
        if !min.is_finite() || !max.is_finite() || min < 0. || max < min {
            return Err("--ply-bound-by-num-node needs finite 0 <= MIN <= MAX.".into());
        }
        let factor = json!({"kind":"uniform", "min":min, "max":max});
        for rule in templates_mut(&mut source["rules"])? {
            let bounds = rule
                .as_object_mut()
                .ok_or("Expected a Go rules object.")?
                .entry("moveBounds")
                .or_insert_with(|| json!({}));
            for branch in templates_mut(bounds)? {
                branch
                    .as_object_mut()
                    .ok_or("Expected a moveBounds object.")?
                    .insert("plyBoundByNumNode".into(), factor.clone());
            }
        }
        Ok(())
    }
}
