//! Every pair is (lower seat index, higher seat index), in lexicographic
//! order. Each row describes the first seat as ahead, tied or behind.
use crate::Result;
use std::cmp::Ordering;

pub fn pairs(seats: usize) -> impl Iterator<Item = (usize, usize)> {
    (0..seats).flat_map(move |a| (a + 1..seats).map(move |b| (a, b)))
}

pub fn channels(seats: usize) -> Vec<String> {
    pairs(seats).map(|(a, b)| format!("pair.{a}.{b}")).collect()
}

pub fn exact(order: Ordering) -> [f32; 3] {
    match order {
        Ordering::Greater => [1., 0., 0.],
        Ordering::Equal => [0., 1., 0.],
        Ordering::Less => [0., 0., 1.],
    }
}

/// A signed heuristic lead with no separate estimate of a tie.
pub fn from_lead(lead: f32) -> [f32; 3] {
    [(1. + lead) * 0.5, 0., (1. - lead) * 0.5]
}

pub fn count(seats: usize) -> usize {
    seats * (seats - 1) / 2
}

/// Mean win-minus-loss against all other seats, in fixed seat order.
/// This excludes any score term a game may use in its search utility.
pub fn advantages(seats: usize, probabilities: &[f32]) -> Vec<f32> {
    let mut values = vec![0.; seats];
    for ((a, b), row) in pairs(seats).zip(probabilities.as_chunks::<3>().0) {
        let margin = (row[0] - row[2]) / (seats - 1) as f32;
        values[a] += margin;
        values[b] -= margin;
    }
    values
}

/// Allow float32 roundoff from softmax and incremental search means.
pub fn validate(probabilities: &[f32], pairs: usize) -> Result<()> {
    let (rows, rest) = probabilities.as_chunks::<3>();
    if !rest.is_empty()
        || rows.len() != pairs
        || rows.iter().any(|row| {
            !row.iter().all(|v| (0.0..=1.0).contains(v))
                || (row.iter().sum::<f32>() - 1.).abs() > 1e-4
        })
    {
        return Err("Invalid pairwiseAhead probabilities.".into());
    }
    Ok(())
}
