//! Pair order is shared by the neural layout, heuristic estimates and results.
//! Each triple is [first ahead, tied, second ahead].
mod score;
use super::{Go, State};
use crate::{
    ai::{
        pairwise::{self, exact, pairs},
        Estimate, Forecast, Projection, ScoreForecast, SearchControl, Utility, WinLoss,
    },
    game::{Game, Outcome, Position, Termination},
    Id, Result,
};
pub use score::GoSearchUtility;
use score::ScoreCurve;
use serde::{Deserialize, Serialize};

#[derive(Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields, default)]
pub struct GoUtility {
    pub punish_early_resign: bool,
    #[serde(deserialize_with = "multiplier")]
    pub score_utility_multiplier: f64,
}

impl Default for GoUtility {
    fn default() -> Self {
        Self {
            punish_early_resign: false,
            score_utility_multiplier: 1.,
        }
    }
}

fn multiplier<'de, D: serde::Deserializer<'de>>(d: D) -> std::result::Result<f64, D::Error> {
    let value = f64::deserialize(d)?;
    if !value.is_finite() || value < 0. {
        return Err(serde::de::Error::custom(
            "scoreUtilityMultiplier must be finite and nonnegative.",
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

pub struct GoProjection {
    objective: GoUtility,
    curve: ScoreCurve,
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
    /// bounded score term by multiplier/k, then normalize to [-1, 1].
    fn combine(
        &self,
        seats: usize,
        resigned: &[Id],
        mut ranks: Vec<f32>,
        score_term: impl Fn(usize, usize, usize) -> f64,
    ) -> Estimate {
        if seats == 1 {
            return Estimate::projected(vec![0.], vec![]);
        }
        let k = (seats - 1) as f64;
        let weight = self.score_utility_multiplier;
        let rank_weight = 1. / (k + weight);
        let score_weight = (weight / (k + weight)) / k;
        let order = self.resignation_order(seats, resigned);
        let mut sums = vec![0.; seats];
        for (i, ((a, b), rank)) in pairs(seats).zip(ranks.as_chunks_mut::<3>().0).enumerate() {
            let value = if let Some(fixed) = settled(&order, a, b) {
                *rank = fixed;
                0. // A resignation fixes the rank but has no point margin.
            } else if weight == 0. {
                0.
            } else {
                score_term(i, a, b)
            };
            let advantage =
                rank_weight * (f64::from(rank[0]) - f64::from(rank[2])) + score_weight * value;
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
    type SearchSettings = GoSearchUtility;
    type Projection = GoProjection;

    fn validate_settings(settings: &GoSearchUtility) -> Result<()> {
        settings.validate()
    }

    fn base(&self, game: &G) -> GoProjection {
        GoProjection {
            objective: self.clone(),
            curve: ScoreCurve::uncentered(game.info().board.len()),
        }
    }

    fn search_control(game: &G) -> Option<SearchControl> {
        (game.info().seats.len() > 1).then_some(SearchControl::ScoreCenter)
    }

    fn needs_root_forecast(&self, game: &G, settings: &GoSearchUtility) -> bool {
        Self::search_control(game).is_some()
            && self.score_utility_multiplier > 0.
            && settings.dynamic_score_fraction > 0.
    }

    fn prepare(
        &self,
        game: &G,
        settings: &GoSearchUtility,
        root: &Forecast,
    ) -> Result<GoProjection> {
        let mut projection = self.base(game);
        let seats = game.info().seats.len();
        if self.needs_root_forecast(game, settings) {
            projection.curve = projection.curve.centered(seats, settings, &root.scores)?;
        }
        Ok(projection)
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
}

impl<G: GoScores> Projection<G> for GoProjection {
    fn project(&self, game: &G, p: &Position<G::State>, forecast: Forecast) -> Result<Estimate> {
        let seats = game.info().seats.len();
        let count = pairwise::count(seats);
        let Forecast {
            pairwise_ahead: ranks,
            scores,
        } = forecast;
        pairwise::validate(&ranks, count)?;
        let resigned = game.resigned(p);
        let bins = match &scores {
            ScoreForecast::Position(points) | ScoreForecast::Predicted { points, .. }
                if points.len() != seats || !points.iter().all(|x| x.is_finite()) =>
            {
                return Err("Invalid Go score estimates.".into());
            }
            ScoreForecast::Predicted { margins, .. } => score::margin_bins(margins, count)?,
            ScoreForecast::Unscored
                if count > 0 && self.objective.score_utility_multiplier > 0. =>
            {
                return Err("Go score utility requires a score forecast.".into())
            }
            _ => 0,
        };
        let result = self
            .objective
            .combine(seats, resigned, ranks, |i, a, b| match &scores {
                ScoreForecast::Position(points) => self.curve.value(i, points[a] - points[b]),
                ScoreForecast::Predicted { margins, .. } => self.curve.expected(i, margins, bins),
                ScoreForecast::Neutral | ScoreForecast::Unscored => 0.,
            });
        Ok(result.with_scores(match scores {
            ScoreForecast::Position(points) | ScoreForecast::Predicted { points, .. } => {
                Some(points)
            }
            _ => None,
        }))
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
        self.objective
            .combine(seats, game.resigned(p), ranks, |i, a, b| {
                scores
                    .as_ref()
                    .map_or(0., |s| self.curve.value(i, s[a] - s[b]))
            })
            .with_scores(scores)
    }
}
