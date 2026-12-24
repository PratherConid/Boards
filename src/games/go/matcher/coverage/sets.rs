//! Go canonicalizes turn colors as sets and expands an empty setup to
//! zeroes only once the board size is known.
use super::{choices, fields, number, Cases, Coverage, Generator, Number, RangeInclusive, Result};
use crate::go::{generator::Ids, matcher::fields::Ids as IdMatchers};
use itertools::Itertools;
use std::collections::BTreeSet;

pub(super) fn colors(input: &Ids, ms: &[&IdMatchers]) -> Coverage {
    choices(input.alternatives(), ms, |row, allowed| {
        // Fold mandatory IDs first. Equal prefixes at the same depth
        // have identical continuations even when choices repeat IDs.
        let (fixed, variable): (Vec<_>, Vec<_>) = row.iter().partition(|id| {
            let (lo, hi) = id.bounds();
            lo == hi
        });
        let required = fixed
            .into_iter()
            .map(|id| id.bounds().0)
            .sorted()
            .dedup()
            .collect_vec();
        let mut stack = vec![(0, required)];
        let mut seen = BTreeSet::new();
        let mut cases = Cases::default();
        while let Some((i, set)) = stack.pop() {
            let Some(cell) = variable.get(i) else {
                cases.observe(allowed, |p| {
                    p.len() == set.len() && p.iter().zip(&set).all(|(m, &id)| m.matches(id))
                })?;
                continue;
            };
            for value in cell.values().unique() {
                let mut next = set.clone();
                if let Err(at) = next.binary_search(&value) {
                    next.insert(at, value);
                }
                if allowed.iter().all(|v| next.len() > v.len()) {
                    return Err(String::new());
                }
                if seen.insert((i, next.clone())) {
                    stack.push((i + 1, next));
                }
            }
        }
        Ok(cases)
    })
}

/// Only lengths mentioned in a matcher distinguish empty positions.
/// Split at those sizes so a large vertex bound does not require a scan.
pub(super) fn opening_sizes(
    length: usize,
    ms: &[&IdMatchers],
    sizes: &RangeInclusive<u64>,
) -> Result<Vec<RangeInclusive<u64>>> {
    let mut spans = vec![];
    if length != 0 {
        let n = length as u64;
        if !sizes.contains(&n) {
            return Err("setup".into());
        }
        spans.push(n..=n);
        return Ok(spans);
    }
    let lengths = ms
        .iter()
        .filter_map(|m| m.alternatives())
        .flatten()
        .map(|p| p.len() as u64)
        .filter(|n| sizes.contains(n))
        .collect::<BTreeSet<_>>();
    let mut start = *sizes.start();
    for n in lengths {
        if start < n {
            spans.push(start..=n - 1);
        }
        spans.push(n..=n);
        start = n + 1;
    }
    if start <= *sizes.end() {
        spans.push(start..=*sizes.end());
    }
    Ok(spans)
}

pub(super) fn setup(row: &[Generator<u64>], ms: &[&IdMatchers], n: u64) -> Coverage {
    choices(&[row], ms, |row, patterns| {
        let mut cases = Cases::default();
        if row.is_empty() {
            cases.observe(patterns, |p| {
                p.is_empty() || (p.len() as u64 == n && p.iter().all(|m| m.matches(0)))
            })?;
        } else {
            cases.observe(patterns, |p| p.is_empty() || p.len() == row.len())?;
            let zero = Number::Exact(0);
            for (i, cell) in row.iter().enumerate() {
                let ids = fields(patterns, |p| p.get(i).unwrap_or(&zero));
                cases.and(&format!("[{i}]"), number(cell, &ids))?;
            }
        }
        Ok(cases)
    })
}
