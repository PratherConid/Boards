//! Pair order is shared by the neural layout, heuristic estimates and results.
//! Each triple is [first ahead, tied, second ahead].
use super::{Go, State};
use crate::{
    ai::{
        pairwise::{self, exact, pairs},
        Estimate, Forecast, Payoff, Utility, WinLoss,
    },
    game::{Game, Outcome, Position, Termination},
    Id, Result,
};
use serde::{Deserialize, Serialize};

#[derive(Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields, default)]
pub struct GoUtility {
    pub punish_early_resign: bool,
    #[serde(deserialize_with = "multiplier")]
    pub static_utility_multiplier: f64,
}

impl Default for GoUtility {
    fn default() -> Self {
        Self {
            punish_early_resign: false,
            static_utility_multiplier: 1.,
        }
    }
}

fn multiplier<'de, D: serde::Deserializer<'de>>(d: D) -> std::result::Result<f64, D::Error> {
    let value = f64::deserialize(d)?;
    if !value.is_finite() || value < 0. {
        return Err(serde::de::Error::custom(
            "staticUtilityMultiplier must be finite and nonnegative.",
        ));
    }
    Ok(value)
}

pub trait GoScores: Game {
    fn final_scores(&self, p: &Position<Self::State>) -> Vec<f64>;
}

impl GoScores for Go {
    fn final_scores(&self, p: &Position<State>) -> Vec<f64> {
        self.core.score(&p.state.world).seats
    }
}

/// A heuristic estimates a signed lead, with no separate draw prediction.
pub(super) fn forecast(scores: Vec<f64>, lead: impl Fn(f64) -> f32) -> Forecast {
    let pairwise_ahead = pairs(scores.len())
        .flat_map(|(a, b)| pairwise::from_lead(lead(scores[a] - scores[b])))
        .collect();
    Forecast {
        pairwise_ahead,
        payoff: Payoff::Scores(scores),
    }
}

impl GoUtility {
    /// With k opponents the smallest strict rank gap is 2/k. Weight the
    /// bounded static term by multiplier/k, then normalize to [-1, 1].
    fn combine(
        &self,
        seats: usize,
        vertices: usize,
        resigned: &[Id],
        forecast: Forecast,
    ) -> Estimate {
        let Forecast {
            pairwise_ahead: mut ranks,
            payoff,
        } = forecast;
        if resigned.is_empty() {
            if let Payoff::Utilities(values) = payoff {
                return Estimate::projected(values, ranks);
            }
        }
        let k = (seats - 1) as f64;
        let weight = self.static_utility_multiplier;
        let scale = 2. * (vertices as f64).sqrt();
        let rank_weight = 1. / (k + weight);
        let static_weight = (weight / (k + weight)) / k;
        let order = self.resignation_order(seats, resigned);
        let mut sums = vec![0.; seats];
        for ((a, b), rank) in pairs(seats).zip(ranks.as_chunks_mut::<3>().0) {
            let mut margin = 0.;
            if !order.is_empty() && (order[a] < seats || order[b] < seats) {
                // A resignation fixes the result but has no point margin.
                *rank = exact(order[a].cmp(&order[b]));
            } else {
                match &payoff {
                    Payoff::Utilities(_) => continue, // Already included in the prediction.
                    Payoff::Scores(scores) if weight > 0. => {
                        margin = std::f64::consts::FRAC_2_PI
                            * libm::atan((scores[a] - scores[b]) / scale);
                    }
                    _ => {}
                }
            }
            let advantage = rank_weight * f64::from(rank[0] - rank[2]) + static_weight * margin;
            sums[a] += advantage;
            sums[b] -= advantage;
        }
        let utilities = if let Payoff::Utilities(mut predicted) = payoff {
            // Each unresolved opponent can change the fixed contribution by
            // at most 1/k. A resigned seat has no unresolved comparisons.
            let remaining = (k - resigned.len() as f64) / k;
            for (seat, u) in predicted.iter_mut().enumerate() {
                let radius = if order[seat] < seats { 0. } else { remaining };
                *u = u.clamp((sums[seat] - radius) as f32, (sums[seat] + radius) as f32);
            }
            predicted
        } else {
            sums.into_iter().map(|sum| sum as f32).collect()
        };
        Estimate::projected(utilities, ranks)
    }

    fn resignation_order(&self, seats: usize, resigned: &[Id]) -> Vec<usize> {
        // Active seats outrank all resignations. Even an unfinished position
        // fixes these comparisons, independently of the evaluator.
        let mut order = Vec::new();
        if !resigned.is_empty() {
            order.resize(seats, seats);
            for (i, seat) in resigned.iter().enumerate() {
                order[seat.index()] = if self.punish_early_resign { i } else { 0 };
            }
        }
        order
    }
}

impl<G: GoScores> Utility<G> for GoUtility {
    fn project(&self, game: &G, p: &Position<G::State>, forecast: Forecast) -> Result<Estimate> {
        let seats = game.info().seats.len();
        pairwise::validate(&forecast.pairwise_ahead, pairwise::count(seats))?;
        if seats == 1 {
            // No comparison can predict a lead. Exact terminal results still come from the rules.
            return Ok(Estimate::projected(vec![0.], vec![]));
        }
        match &forecast.payoff {
            Payoff::Scores(points)
                if points.len() != seats || !points.iter().all(|x| x.is_finite()) =>
            {
                return Err("Invalid Go score estimates.".into())
            }
            Payoff::Utilities(u)
                if u.len() != seats || !u.iter().all(|x| (-1.0..=1.0).contains(x)) =>
            {
                return Err("Invalid Go utility predictions.".into())
            }
            _ => {}
        }
        Ok(self.combine(seats, game.info().board.len(), game.resigned(p), forecast))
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
        self.combine(
            seats,
            game.info().board.len(),
            game.resigned(p),
            Forecast {
                pairwise_ahead: ranks,
                payoff: Payoff::Scores(scores),
            },
        )
    }
}
