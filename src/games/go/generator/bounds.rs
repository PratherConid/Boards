//! A bound is sampled once for each fresh game, after board construction.
//! Only the resulting absolute limit belongs to the rules and trajectory.
use super::{ConfigGenerator, Draw, Generator, Limit, Resolve, Result};
use crate::{
    ai::{generation::templates_mut, matching::Number},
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
    pub(in crate::go) fn covered_by(
        &self,
        matcher: &Number<u64, Option<u64>>,
        sizes: &RangeInclusive<u64>,
    ) -> bool {
        let Some(factor) = &self.ply_bound_by_num_node else {
            return self.max_plies.covered_by(matcher);
        };
        if matches!(matcher, Number::Any {}) {
            return true;
        }
        let (lo, hi) = factor.bounds();
        if matches!(matcher, Number::Range { .. }) {
            return self.max_plies.within(|cap| {
                matcher.matches(Some(scaled(cap, lo, *sizes.start())))
                    && matcher.matches(Some(scaled(cap, hi, *sizes.end())))
            });
        }

        // For independent caps A and B, min(A, B) can take exactly the
        // values of either cap up to min(max A, max B). Null is unlimited.
        let (first, last) = self.max_plies.bounds();
        let largest_cap = if first.is_none() { None } else { last };
        let top = scaled(largest_cap, hi, *sizes.end());
        let accepts = |n| matcher.matches(Some(n));
        if !accepts(top) {
            return false;
        }
        let below_top = match &self.max_plies {
            Generator::Range(_) => self
                .max_plies
                .values()
                .take_while(|&n| n < Some(top))
                .all(|n| matcher.matches(n)),
            other => other.within(|n| n.is_none_or(|n| n >= top || accepts(n))),
        };
        if !below_top {
            return false;
        }
        let (start, mut end) = (*sizes.start(), *sizes.end());
        if start == 1 && end > top {
            // Avoid walking up to a potentially huge nBound. Factors >= 1
            // reach the cap by size 'top'. Smaller ones visit every integer
            // from zero to their final value, so the first gap decides.
            let Some(gap) = (0..top).find(|&n| !accepts(n)) else {
                return true;
            };
            if !factor.all_rounded(|k| scaled(Some(end), k, end), |v| v == end || v < gap) {
                return false;
            }
            end = top;
        }
        (start..=end).all(|n| factor.all_rounded(|k| scaled(Some(top), k, n), accepts))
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
