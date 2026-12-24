//! Games define what an outcome means. Search compares one utility per seat.
//! Training also needs the underlying predictions, which can be richer.
use crate::{
    game::{Game, Outcome, Position},
    Result,
};
use serde::{de::DeserializeOwned, Deserialize, Serialize};
use serde_json::{Map, Value};

pub type Options = Map<String, Value>;

/// The outcome head and the search objective need not have the same shape.
/// A heuristic may already have point totals. A model trained on the objective
/// supplies the finished projection directly, without estimating points.
pub struct Forecast {
    pub outcomes: Vec<f32>,
    pub payoff: Payoff,
}

pub enum Payoff {
    FromOutcomes,
    Scores(Vec<f64>),
    Utilities(Vec<f32>),
}

impl Forecast {
    pub fn outcomes(outcomes: Vec<f32>) -> Self {
        Self {
            outcomes,
            payoff: Payoff::FromOutcomes,
        }
    }
}

/// Allow float32 roundoff from softmax and incremental search means.
pub(crate) fn check_probabilities(values: &[f32], classes: usize) -> Result<()> {
    if values.chunks_exact(classes).any(|row| {
        !row.iter().all(|v| (0.0..=1.0).contains(v)) || (row.iter().sum::<f32>() - 1.).abs() > 1e-4
    }) {
        return Err("Invalid outcome probabilities.".into());
    }
    Ok(())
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

    fn neutral(seats: usize) -> Vec<f32>;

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
    // Only retain separate targets when the prediction cannot be recovered
    // from the utilities. Interactive builds never need the extra storage.
    #[cfg(all(feature = "training", not(target_arch = "wasm32")))]
    outcomes: Option<Vec<f32>>,
}

impl Estimate {
    pub fn seats(utilities: Vec<f32>) -> Self {
        Self {
            utilities,
            #[cfg(all(feature = "training", not(target_arch = "wasm32")))]
            outcomes: None,
        }
    }

    pub fn projected(utilities: Vec<f32>, outcomes: Vec<f32>) -> Self {
        #[cfg(not(all(feature = "training", not(target_arch = "wasm32"))))]
        drop(outcomes);
        Self {
            utilities,
            #[cfg(all(feature = "training", not(target_arch = "wasm32")))]
            outcomes: Some(outcomes),
        }
    }

    #[cfg(all(feature = "training", not(target_arch = "wasm32")))]
    pub fn targets(&self) -> &[f32] {
        self.outcomes.as_deref().unwrap_or(&self.utilities)
    }

    pub(super) fn update(&mut self, sample: &Self, visits: u32) {
        let update = |mean: &mut [f32], values: &[f32]| {
            debug_assert_eq!(mean.len(), values.len());
            for (m, v) in mean.iter_mut().zip(values) {
                *m += (v - *m) / visits as f32;
            }
        };
        update(&mut self.utilities, &sample.utilities);
        #[cfg(all(feature = "training", not(target_arch = "wasm32")))]
        if let Some(outcomes) = &mut self.outcomes {
            update(outcomes, sample.targets());
        }
    }
}

/// Standard win/draw/loss objective. Tied leaders draw and other seats lose.
#[derive(Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct WinLoss {}

impl<G: Game> Utility<G> for WinLoss {
    fn neutral(seats: usize) -> Vec<f32> {
        vec![0.; seats]
    }

    fn project(&self, game: &G, _: &Position<G::State>, forecast: Forecast) -> Result<Estimate> {
        let values = forecast.outcomes;
        if !matches!(forecast.payoff, Payoff::FromOutcomes)
            || values.len() != game.info().seats.len()
            || !values.iter().all(|v| (-1.0..=1.0).contains(v))
        {
            return Err("Invalid seat values from evaluator.".into());
        }
        Ok(Estimate::seats(values))
    }

    fn terminal(&self, game: &G, _: &Position<G::State>, result: &Outcome) -> Estimate {
        let mut values =
            vec![if result.winners.is_empty() { 0. } else { -1. }; game.info().seats.len()];
        for winner in &result.winners {
            values[winner.index()] = if result.winners.len() == 1 { 1. } else { 0. };
        }
        Estimate::seats(values)
    }
}
