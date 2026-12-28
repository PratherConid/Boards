//! Pair order is shared by the neural layout, heuristic estimates and results.
//! Each triple is [first ahead, tied, second ahead].
use super::{Go, State};
use crate::{
    ai::{
        pairwise::{self, exact, pairs},
        Estimate, Forecast, Prediction, ScoreForecast, Utility, WinLoss,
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

pub(super) fn scored(result: &Outcome) -> bool {
    matches!(result.kind, Termination::Passes | Termination::MoveLimit)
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
        scores: ScoreForecast::Position(scores),
    }
}

/// The center is zero for every pair. Terminal scores and heuristic assessments
/// are point values. Neural evaluation integrates this function over margins.
fn static_value(margin: f64, vertices: usize) -> f64 {
    std::f64::consts::FRAC_2_PI * libm::atan(margin / (2. * (vertices as f64).sqrt()))
}

/// One bound encoder serves one concrete board and model. Prepare the bin
/// values on its first validated prediction, so replay pays no inference cost.
pub(super) fn neural_forecast(bins: usize) -> impl Fn(&Prediction) -> Result<Forecast> {
    let values = std::cell::OnceCell::<Vec<f64>>::new();
    move |prediction| {
        let points = prediction
            .scores
            .as_deref()
            .ok_or("Go requires seat scores.")?;
        let pairwise_values = if bins == 0 {
            vec![]
        } else {
            let probabilities = prediction
                .score_margin_distribution
                .as_deref()
                .ok_or("Go requires scoreMarginDistribution.")?;
            let values = values.get_or_init(|| {
                let zero = (bins - 1) as f64 / 2.;
                (0..bins)
                    .map(|i| static_value(i as f64 - zero, prediction.sites.len()))
                    .collect()
            });
            // E[f(D)] for each predicted margin D. The point totals below
            // serve analysis only and never stand in for this distribution.
            probabilities
                .chunks_exact(bins)
                .map(|row| {
                    row.iter()
                        .zip(values)
                        .map(|(&p, &v)| f64::from(p) * v)
                        .sum()
                })
                .collect()
        };
        Ok(Forecast {
            pairwise_ahead: prediction.pairwise_ahead.clone().unwrap_or_default(),
            scores: ScoreForecast::Predicted {
                points: points.iter().copied().map(f64::from).collect(),
                pairwise_values,
            },
        })
    }
}

impl GoUtility {
    fn resignation_order(&self, seats: usize, resigned: &[Id]) -> Vec<usize> {
        let mut order = Vec::new();
        if !resigned.is_empty() {
            order.resize(seats, seats);
            for (i, seat) in resigned.iter().enumerate() {
                order[seat.index()] = if self.punish_early_resign { i } else { 0 };
            }
        }
        order
    }

    /// With k opponents the smallest strict rank gap is 2/k. Weight the
    /// bounded static term by multiplier/k, then normalize to [-1, 1].
    fn combine(
        &self,
        seats: usize,
        resigned: &[Id],
        mut ranks: Vec<f32>,
        static_term: impl Fn(usize, usize, usize) -> f64,
    ) -> Estimate {
        if seats == 1 {
            return Estimate::projected(vec![0.], vec![]);
        }
        let k = (seats - 1) as f64;
        let weight = self.static_utility_multiplier;
        let rank_weight = 1. / (k + weight);
        let static_weight = (weight / (k + weight)) / k;
        let order = self.resignation_order(seats, resigned);
        let mut sums = vec![0.; seats];
        for (i, ((a, b), rank)) in pairs(seats).zip(ranks.as_chunks_mut::<3>().0).enumerate() {
            let value = if let Some(fixed) = settled(&order, a, b) {
                *rank = fixed;
                0. // A resignation fixes the rank but has no point margin.
            } else if weight == 0. {
                0.
            } else {
                static_term(i, a, b)
            };
            let advantage =
                rank_weight * (f64::from(rank[0]) - f64::from(rank[2])) + static_weight * value;
            sums[a] += advantage;
            sums[b] -= advantage;
        }
        Estimate::projected(sums.into_iter().map(|x| x as f32).collect(), ranks)
    }
}

fn settled(order: &[usize], a: usize, b: usize) -> Option<[f32; 3]> {
    (!order.is_empty() && (order[a] < order.len() || order[b] < order.len()))
        .then(|| exact(order[a].cmp(&order[b])))
}

impl<G: GoScores> Utility<G> for GoUtility {
    fn project(&self, game: &G, p: &Position<G::State>, forecast: Forecast) -> Result<Estimate> {
        let seats = game.info().seats.len();
        let vertices = game.info().board.len();
        let count = pairwise::count(seats);
        let Forecast {
            pairwise_ahead: ranks,
            scores,
        } = forecast;
        pairwise::validate(&ranks, count)?;
        let resigned = game.resigned(p);
        match &scores {
            ScoreForecast::Position(points) | ScoreForecast::Predicted { points, .. }
                if points.len() != seats || !points.iter().all(|x| x.is_finite()) =>
            {
                return Err("Invalid Go score estimates.".into());
            }
            ScoreForecast::Predicted {
                pairwise_values, ..
            } if pairwise_values.len() != count => {
                return Err("Go needs a score margin prediction for each pair.".into())
            }
            ScoreForecast::Unscored if count > 0 && self.static_utility_multiplier > 0. => {
                return Err("Go static utility requires a score forecast.".into())
            }
            _ => {}
        }
        let result = self.combine(seats, resigned, ranks, |i, a, b| match &scores {
            ScoreForecast::Position(points) => static_value(points[a] - points[b], vertices),
            ScoreForecast::Predicted {
                pairwise_values, ..
            } => pairwise_values[i],
            ScoreForecast::Neutral | ScoreForecast::Unscored => 0.,
        });
        Ok(result.with_scores(match scores {
            ScoreForecast::Position(points) | ScoreForecast::Predicted { points, .. } => {
                Some(points)
            }
            _ => None,
        }))
    }

    #[cfg(all(feature = "training", not(target_arch = "wasm32")))]
    fn validate_search(
        &self,
        game: &G,
        p: &Position<G::State>,
        ranks: &[f32],
        scores: Option<&[f32]>,
    ) -> Result<()> {
        let seats = game.info().seats.len();
        pairwise::validate(ranks, pairwise::count(seats))?;
        if scores.is_some_and(|s| s.len() != seats || !s.iter().all(|x| x.is_finite())) {
            return Err("Invalid Go score estimates.".into());
        }
        let order = self.resignation_order(seats, game.resigned(p));
        for ((a, b), rank) in pairs(seats).zip(ranks.as_chunks::<3>().0) {
            if settled(&order, a, b).is_some_and(|fixed| *rank != fixed) {
                return Err("Pairwise predictions contradict the recorded position.".into());
            }
        }
        Ok(())
    }

    fn terminal(&self, game: &G, p: &Position<G::State>, result: &Outcome) -> Estimate {
        let seats = game.info().seats.len();
        let scores = scored(result).then(|| game.final_scores(p));
        if seats == 1 {
            return WinLoss {}.terminal(game, p, result).with_scores(scores);
        }
        let ranks = pairs(seats)
            .flat_map(|(a, b)| {
                exact(scores.as_ref().map_or(std::cmp::Ordering::Equal, |s| {
                    s[a].partial_cmp(&s[b]).expect("finite Go scores")
                }))
            })
            .collect();
        self.combine(seats, game.resigned(p), ranks, |_, a, b| {
            scores
                .as_ref()
                .map_or(0., |s| static_value(s[a] - s[b], game.info().board.len()))
        })
        .with_scores(scores)
    }
}
