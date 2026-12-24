//! Pair order is shared by the neural layout, heuristic estimates and results.
//! Each triple is [first ahead, tied, second ahead].
use super::{Go, State};
use crate::{
    ai::{Estimate, Utility, WinLoss},
    game::{Game, Outcome, Position, Termination},
    Id, Result,
};
use serde::{Deserialize, Serialize};
use std::cmp::Ordering;

#[derive(Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields, default)]
pub struct GoUtility {
    pub punish_early_resign: bool,
}

pub trait GoScores: Game {
    fn final_scores(&self, p: &Position<Self::State>) -> Vec<f64>;
}

impl GoScores for Go {
    fn final_scores(&self, p: &Position<State>) -> Vec<f64> {
        self.core.score(&p.state.world).seats
    }
}

pub(crate) fn pairs(seats: usize) -> impl Iterator<Item = (usize, usize)> {
    (0..seats).flat_map(move |a| (a + 1..seats).map(move |b| (a, b)))
}

fn exact(order: Ordering) -> [f32; 3] {
    match order {
        Ordering::Greater => [1., 0., 0.],
        Ordering::Equal => [0., 1., 0.],
        Ordering::Less => [0., 0., 1.],
    }
}

/// A heuristic estimates a signed lead, with no separate draw prediction.
pub(super) fn forecast(scores: &[f64], lead: impl Fn(f64) -> f32) -> Vec<f32> {
    if scores.len() == 1 {
        return vec![0.];
    }
    pairs(scores.len())
        .flat_map(|(a, b)| {
            let v = lead(scores[a] - scores[b]);
            [(1. + v) * 0.5, 0., (1. - v) * 0.5]
        })
        .collect()
}

impl GoUtility {
    fn project(&self, seats: usize, resigned: &[Id], mut ranks: Vec<f32>) -> Estimate {
        // Active seats outrank all resignations. Even an unfinished position
        // fixes these comparisons, independently of the evaluator.
        let mut order = Vec::new();
        if !resigned.is_empty() {
            order.resize(seats, seats);
            for (i, seat) in resigned.iter().enumerate() {
                order[seat.index()] = if self.punish_early_resign { i } else { 0 };
            }
        }
        let mut utilities = vec![0.; seats];
        for ((a, b), rank) in pairs(seats).zip(ranks.as_chunks_mut::<3>().0) {
            if !order.is_empty() && (order[a] < seats || order[b] < seats) {
                *rank = exact(order[a].cmp(&order[b]));
            }
            let advantage = rank[0] - rank[2];
            utilities[a] += advantage;
            utilities[b] -= advantage;
        }
        for u in &mut utilities {
            *u /= (seats - 1) as f32;
        }
        Estimate::projected(utilities, ranks)
    }
}

impl<G: GoScores> Utility<G> for GoUtility {
    fn neutral(seats: usize) -> Vec<f32> {
        if seats == 1 {
            return vec![0.];
        }
        vec![1. / 3.; seats * (seats - 1) / 2 * 3]
    }

    fn predict(&self, game: &G, p: &Position<G::State>, values: Vec<f32>) -> Result<Estimate> {
        let seats = game.info().seats.len();
        if seats == 1 {
            return WinLoss {}.predict(game, p, values);
        }
        if values.len() != seats * (seats - 1) / 2 * 3 {
            return Err("Invalid number of Go pair predictions.".into());
        }
        crate::ai::check_probabilities(&values, 3)?;
        Ok(self.project(seats, game.resigned(p), values))
    }

    fn terminal(&self, game: &G, p: &Position<G::State>, result: &Outcome) -> Estimate {
        let seats = game.info().seats.len();
        if seats == 1 {
            return WinLoss {}.terminal(game, p, result);
        }
        let scores = match result.kind {
            Termination::Passes | Termination::MoveLimit => game.final_scores(p),
            // A draw ties the remaining seats. Resignations and timeouts have
            // at most one remaining seat and need no board score.
            _ => vec![0.; seats],
        };
        let ranks = pairs(seats)
            .flat_map(|(a, b)| exact(scores[a].partial_cmp(&scores[b]).expect("finite Go scores")))
            .collect();
        self.project(seats, game.resigned(p), ranks)
    }
}
