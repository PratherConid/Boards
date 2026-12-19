//! Apply temperature to complete moves, combining equivalent permutations.
//! Then sample the actual ordered path used for conditional policy labels.
use super::Weights;
use crate::{ai::Search, game::Sampler, moves::Choice, Id, Result};
use std::collections::BTreeMap;

fn draw(weights: &[f64], temperature: f64, rng: &mut Sampler) -> Result<usize> {
    let largest = weights.iter().copied().fold(0., f64::max);
    if largest <= 0. {
        return Err("No complete move with positive weight.".into());
    }
    let scaled = |&w: &f64| {
        if temperature <= 1e-4 {
            f64::from(w == largest)
        } else {
            libm::pow(w / largest, 1. / temperature)
        }
    };
    let mut r = rng.fraction() * weights.iter().map(scaled).sum::<f64>();
    let mut last = 0;
    for (i, w) in weights.iter().map(scaled).enumerate() {
        if w > 0. {
            last = i;
            r -= w;
            if r < 0. {
                break;
            }
        }
    }
    Ok(last)
}

struct Candidate {
    choice: Choice,
    paths: Vec<usize>,
    weights: Vec<f64>,
}

pub(super) type Samples = Vec<(Vec<Id>, u32)>;

pub(super) fn choose(
    tree: &Search,
    finish: usize,
    counts: &[(Id, u32)],
    weights: &Weights,
    temperature: f64,
    rng: &mut Sampler,
) -> Result<(Choice, Samples)> {
    // Preserve the conditional distribution below each first action.
    let factors: BTreeMap<_, _> = counts
        .iter()
        .zip(weights)
        .filter(|((_, n), _)| *n > 0)
        .map(|(&(action, n), &(kept, _))| (action, f64::from(kept) / f64::from(n)))
        .collect();
    let mut samples = vec![];
    let mut candidates = BTreeMap::new();
    tree.paths(0, finish, |choice, child, path| {
        let mut steps: Vec<_> = path.iter().copied().map(Id::from).collect();
        steps.push(finish.into());
        let visits = tree.nodes[child].visits;
        let weight = f64::from(visits) * factors[&steps[0]];
        if weight > 0. {
            let entry = candidates
                .entry(&choice.r#move)
                .or_insert_with(|| Candidate {
                    choice: choice.clone(),
                    paths: vec![],
                    weights: vec![],
                });
            entry.paths.push(samples.len());
            entry.weights.push(weight);
        }
        samples.push((steps, visits));
    });
    let totals: Vec<_> = candidates
        .values()
        .map(|c| c.weights.iter().sum())
        .collect();
    let index = draw(&totals, temperature, rng)?;
    let chosen = candidates.into_values().nth(index).unwrap();
    let selected = chosen.paths[draw(&chosen.weights, 1., rng)?];
    let path = &samples[selected].0;
    let mut choice = chosen.choice;
    choice.selections = path[..path.len() - 1].to_vec();
    Ok((choice, samples))
}
