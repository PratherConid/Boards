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

/// A point assessment and a forecast of final points have different semantics.
/// A neutral teacher makes no score claim, even for a scored game.
pub enum ScoreForecast {
    Unscored,
    Neutral,
    Position(Vec<f64>),
    Predicted {
        points: Vec<f64>,
        /// Signed point distributions in pair order, before any search objective.
        margins: Vec<f32>,
    },
}

pub struct Forecast {
    /// One triple per pair. A solo game has zero pairs.
    pub pairwise_ahead: Vec<f32>,
    pub scores: ScoreForecast,
}

impl Forecast {
    pub fn pairs(pairwise_ahead: Vec<f32>) -> Self {
        Self {
            pairwise_ahead,
            scores: ScoreForecast::Unscored,
        }
    }

    pub fn uniform(seats: usize) -> Self {
        Self {
            pairwise_ahead: vec![1. / 3.; 3 * pairwise::count(seats)],
            scores: ScoreForecast::Neutral,
        }
    }
}

pub type SearchSettings<G> = <<G as super::Evaluate>::Utility as Utility<G>>::SearchSettings;
pub type RootProjection<G> = <<G as super::Evaluate>::Utility as Utility<G>>::Projection;

/// The game advertises the search control that applies to this configuration.
#[derive(Serialize)]
#[cfg_attr(feature = "view-types", derive(ts_rs::TS))]
#[serde(rename_all = "camelCase")]
pub enum SearchControl {
    ScoreCenter,
}

/// A single root fixes the utility of every visit, including terminal visits.
pub trait Projection<G: Game> {
    fn project(&self, game: &G, p: &Position<G::State>, forecast: Forecast) -> Result<Estimate>;
    fn terminal(&self, game: &G, p: &Position<G::State>, result: &Outcome) -> Estimate;
}

pub trait Utility<G: Game>: Clone + Default + PartialEq + Serialize + DeserializeOwned {
    type SearchSettings: Default + PartialEq + Serialize + DeserializeOwned;
    type Projection: Projection<G>;

    fn read(options: &Options) -> Result<Self> {
        serde_json::from_value(Value::Object(options.clone()))
            .map_err(|e| format!("Invalid utility settings: {e}"))
    }

    fn settings(&self) -> Options {
        fields(self)
    }

    fn read_search(options: &Options) -> Result<Self::SearchSettings> {
        let settings = serde_json::from_value(Value::Object(options.clone()))
            .map_err(|e| format!("Invalid search utility settings: {e}"))?;
        Self::validate_settings(&settings)?;
        Ok(settings)
    }

    fn validate_settings(_: &Self::SearchSettings) -> Result<()> {
        Ok(())
    }

    fn search_control(_game: &G) -> Option<SearchControl> {
        None
    }

    /// A forced root normally needs no prediction.
    fn needs_root_forecast(&self, _game: &G, _settings: &Self::SearchSettings) -> bool {
        false
    }

    /// Root-independent projection for final game results and training labels.
    fn base(&self, game: &G) -> Self::Projection;

    fn prepare(
        &self,
        game: &G,
        _settings: &Self::SearchSettings,
        _root: &Forecast,
    ) -> Result<Self::Projection> {
        Ok(self.base(game))
    }

    /// A replay stores search means, not the distribution at each leaf.
    /// Validate the recorded fields without trying to reconstruct a leaf.
    #[cfg(all(feature = "training", not(target_arch = "wasm32")))]
    fn validate_search(
        &self,
        game: &G,
        p: &Position<G::State>,
        ranks: &[f32],
        scores: Option<&[f32]>,
    ) -> Result<()>;
}

/// Resolve game and search options through the same game registration.
enum Resolve<'a> {
    Game(&'a Options),
    #[cfg(all(feature = "training", not(target_arch = "wasm32")))]
    Search(&'a Options),
}

impl crate::GameKindOperation for Resolve<'_> {
    type Output = Options;
    fn apply<G: super::Evaluate>(self, _: fn(Value) -> Result<G>) -> Result<Options> {
        match self {
            Self::Game(options) => Ok(G::Utility::read(options)?.settings()),
            #[cfg(all(feature = "training", not(target_arch = "wasm32")))]
            Self::Search(options) => Ok(fields(&G::Utility::read_search(options)?)),
        }
    }
}

fn fields(settings: &impl Serialize) -> Options {
    let Value::Object(fields) = serde_json::json!(settings) else {
        unreachable!("Utility settings are objects")
    };
    fields
}

pub fn resolve(game: &str, options: &Options) -> Result<Options> {
    crate::with_game_kind(game, Resolve::Game(options))
}

#[cfg(all(feature = "training", not(target_arch = "wasm32")))]
pub fn resolve_search(game: &str, options: &Options) -> Result<Options> {
    crate::with_game_kind(game, Resolve::Search(options))
}

#[derive(Default)]
pub struct Estimate {
    /// Every seat has a utility after projection, even without a utility head.
    pub utilities: Vec<f32>,
    /// Final points in seat order when every contributing visit has a score.
    pub scores: Option<Vec<f64>>,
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
            scores: None,
            #[cfg(all(feature = "training", not(target_arch = "wasm32")))]
            pairwise_ahead,
        }
    }

    pub fn with_scores(mut self, scores: Option<Vec<f64>>) -> Self {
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
pub(super) fn merge_scores(
    mean: &mut Option<Vec<f64>>,
    points: &Option<Vec<f64>>,
    weight: u32,
    total: u32,
) {
    if total == weight {
        mean.clone_from(points);
    } else if let (Some(values), Some(points)) = (mean.as_mut(), points) {
        for (m, x) in values.iter_mut().zip(points) {
            *m += (x - *m) * f64::from(weight) / f64::from(total);
        }
    } else {
        *mean = None;
    }
}

/// Standard win/draw/loss objective. Tied leaders draw and other seats lose.
#[derive(Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct WinLoss {}

impl<G: Game> Utility<G> for WinLoss {
    type SearchSettings = WinLoss;
    type Projection = WinLoss;

    fn base(&self, _: &G) -> Self {
        self.clone()
    }

    #[cfg(all(feature = "training", not(target_arch = "wasm32")))]
    fn validate_search(
        &self,
        game: &G,
        _: &Position<G::State>,
        ranks: &[f32],
        scores: Option<&[f32]>,
    ) -> Result<()> {
        if scores.is_some() {
            return Err("Win/loss evaluation requires only pairwise predictions.".into());
        }
        pairwise::validate(ranks, pairwise::count(game.info().seats.len()))
    }
}

impl<G: Game> Projection<G> for WinLoss {
    fn project(&self, game: &G, _: &Position<G::State>, forecast: Forecast) -> Result<Estimate> {
        if !matches!(
            forecast.scores,
            ScoreForecast::Unscored | ScoreForecast::Neutral
        ) {
            return Err("Win/loss evaluation requires only pairwise predictions.".into());
        }
        let seats = game.info().seats.len();
        let ranks = forecast.pairwise_ahead;
        pairwise::validate(&ranks, pairwise::count(seats))?;
        let utilities = pairwise::advantages(seats, &ranks);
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
