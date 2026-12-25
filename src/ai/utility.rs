//! Games define what an outcome means. Search compares one utility per seat.
//! Training also needs the underlying predictions, which can be richer.
use super::pairwise;
use crate::{
    game::{Game, Outcome, Position},
    Result,
};
use serde::{de::DeserializeOwned, Deserialize, Serialize};
use serde_json::{Map, Value};

pub type Options = Map<String, Value>;

/// Heads are independent. A direct utility already includes the game's
/// objective, even when the evaluator also predicts scores for analysis.
#[derive(Default)]
pub struct Forecast {
    pub pairwise_ahead: Vec<f32>,
    pub utilities: Vec<f32>,
    pub scores: Vec<f64>,
}

impl Forecast {
    pub fn pairs(pairwise_ahead: Vec<f32>) -> Self {
        Self {
            pairwise_ahead,
            ..Self::default()
        }
    }

    pub fn uniform(seats: usize) -> Self {
        Self::pairs(vec![1. / 3.; 3 * pairwise::count(seats)])
    }
}

pub trait Utility<G: Game>: Clone + Default + PartialEq + Serialize + DeserializeOwned {
    fn read(options: &Options) -> Result<Self> {
        serde_json::from_value(Value::Object(options.clone()))
            .map_err(|e| format!("Invalid utility settings: {e}"))
    }

    fn settings(&self) -> Options {
        let Value::Object(fields) = serde_json::json!(self) else {
            unreachable!("Utility settings are objects")
        };
        fields
    }

    fn project(&self, game: &G, p: &Position<G::State>, forecast: Forecast) -> Result<Estimate>;

    fn terminal(&self, game: &G, p: &Position<G::State>, result: &Outcome) -> Estimate;
}

pub fn resolve(game: &str, options: &Options) -> Result<Options> {
    struct Resolve<'a>(&'a Options);
    impl crate::GameKindOperation for Resolve<'_> {
        type Output = Options;

        fn apply<G: super::Evaluate>(self, _: fn(Value) -> Result<G>) -> Result<Options> {
            Ok(G::Utility::read(self.0)?.settings())
        }
    }
    crate::with_game_kind(game, Resolve(options))
}

#[derive(Default)]
pub struct Estimate {
    pub utilities: Vec<f32>,
    /// Final points in seat order, empty when this outcome has no score.
    pub scores: Vec<f64>,
    // Only the trainer needs the search mean for each pair.
    #[cfg(all(feature = "training", not(target_arch = "wasm32")))]
    pub pairwise_ahead: Vec<f32>,
}

impl Estimate {
    pub fn projected(utilities: Vec<f32>, pairwise_ahead: Vec<f32>) -> Self {
        #[cfg(not(all(feature = "training", not(target_arch = "wasm32"))))]
        drop(pairwise_ahead);
        Self {
            utilities,
            scores: vec![],
            #[cfg(all(feature = "training", not(target_arch = "wasm32")))]
            pairwise_ahead,
        }
    }

    pub fn with_scores(mut self, scores: Vec<f64>) -> Self {
        self.scores = scores;
        self
    }

    pub(super) fn update(&mut self, sample: &Self, visits: u32) {
        let update = |mean: &mut [f32], values: &[f32]| {
            debug_assert_eq!(mean.len(), values.len());
            for (m, v) in mean.iter_mut().zip(values) {
                *m += (v - *m) / visits as f32;
            }
        };
        update(&mut self.utilities, &sample.utilities);
        merge_scores(&mut self.scores, &sample.scores, 1, visits);
        #[cfg(all(feature = "training", not(target_arch = "wasm32")))]
        update(&mut self.pairwise_ahead, &sample.pairwise_ahead);
    }
}

/// Use the same visits as the reported utility. A forced node has no initial
/// prediction. An unscored outcome leaves the aggregate unavailable.
pub(super) fn merge_scores(mean: &mut Vec<f64>, points: &[f64], weight: u32, total: u32) {
    if total == weight {
        mean.clear();
        mean.extend_from_slice(points);
    } else if points.is_empty() {
        mean.clear();
    } else {
        for (m, x) in mean.iter_mut().zip(points) {
            *m += (x - *m) * f64::from(weight) / f64::from(total);
        }
    }
}

/// Standard win/draw/loss objective. Tied leaders draw and other seats lose.
#[derive(Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct WinLoss {}

impl<G: Game> Utility<G> for WinLoss {
    fn project(&self, game: &G, _: &Position<G::State>, forecast: Forecast) -> Result<Estimate> {
        if !forecast.utilities.is_empty() || !forecast.scores.is_empty() {
            return Err("Win/loss evaluation requires only pairwise predictions.".into());
        }
        let seats = game.info().seats.len();
        let ranks = forecast.pairwise_ahead;
        pairwise::validate(&ranks, pairwise::count(seats))?;
        let mut utilities = vec![0.; seats];
        for ((a, b), row) in pairwise::pairs(seats).zip(ranks.as_chunks::<3>().0) {
            let advantage = (row[0] - row[2]) / (seats - 1) as f32;
            utilities[a] += advantage;
            utilities[b] -= advantage;
        }
        Ok(Estimate::projected(utilities, ranks))
    }

    fn terminal(&self, game: &G, _: &Position<G::State>, result: &Outcome) -> Estimate {
        let mut values: Vec<f32> =
            vec![if result.winners.is_empty() { 0. } else { -1. }; game.info().seats.len()];
        for winner in &result.winners {
            values[winner.index()] = if result.winners.len() == 1 { 1. } else { 0. };
        }
        let ranks = pairwise::pairs(values.len())
            .flat_map(|(a, b)| pairwise::exact(values[a].total_cmp(&values[b])))
            .collect();
        Estimate::projected(values, ranks)
    }
}
