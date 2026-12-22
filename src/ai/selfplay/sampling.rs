//! Apply temperature to complete moves, combining equivalent permutations.
//! Then sample the actual ordered path used for conditional policy labels.
use super::policy::Weight;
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

struct Candidate<'a> {
    choice: &'a Choice,
    paths: Vec<Vec<Id>>,
    weights: Vec<f64>,
}

pub(super) fn choose(
    tree: &Search,
    finish: usize,
    weights: &[Weight],
    temperature: f64,
    rng: &mut Sampler,
) -> Result<Choice> {
    // Preserve the conditional distribution below each first action.
    let factors: BTreeMap<_, _> = tree.nodes[0]
        .edges
        .iter()
        .zip(weights)
        .filter_map(|(edge, weight)| {
            let visits = tree.nodes[edge.child?].visits;
            Some((edge.action, f64::from(weight.play) / f64::from(visits)))
        })
        .collect();
    let mut candidates = BTreeMap::new();
    tree.paths(0, finish, |choice, child, path| {
        let action = path.first().copied().unwrap_or(finish);
        let weight = f64::from(tree.nodes[child].visits) * factors[&action];
        if weight > 0. {
            let entry = candidates
                .entry(&choice.r#move)
                .or_insert_with(|| Candidate {
                    choice,
                    paths: vec![],
                    weights: vec![],
                });
            entry
                .paths
                .push(path.iter().copied().map(Id::from).collect());
            entry.weights.push(weight);
        }
    });
    let totals: Vec<_> = candidates
        .values()
        .map(|c| c.weights.iter().sum())
        .collect();
    let index = draw(&totals, temperature, rng)?;
    let mut chosen = candidates.into_values().nth(index).unwrap();
    let selected = draw(&chosen.weights, 1., rng)?;
    let mut choice = chosen.choice.clone();
    choice.selections = chosen.paths.swap_remove(selected);
    Ok(choice)
}
