//! Resolved training settings. The player and the budget use the same types
//! as standalone play. Only the network factory interprets the architecture.
mod evaluation;
pub(super) use evaluation::Evaluation;

use super::{
    cli::Args,
    runner::{
        encoding::EncoderArgs,
        learner::{Optimizer, ValueTargets},
        plan::{Sampling, SelfPlay},
        schedule::Pool,
        sources::{read_config, Declaration, SourceGenerator},
        MatcherInput,
    },
    Result,
};
use crate::ai::{
    grid::GridSpec,
    model::EncoderOptions,
    selfplay::Exploration,
    targets::{default_horizons, AuxiliaryTargets, NetworkHeads},
    Contract, PlayerOptions, Puct,
};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::path::Path;

/// Network defaults inherited by `describe` when selecting game sources.
pub struct Description {
    pub encoder: String,
    pub encoder_options: EncoderOptions,
    pub grid: Option<GridSpec>,
    pub utility: crate::ai::utility::Options,
    pub matcher: MatcherInput,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Settings {
    pub seed: u64,
    pub model_seed: u64,
    pub sources: SourceGenerator,
    pub game_config_matcher: Value,
    pub encoder: String,
    #[serde(default)]
    pub encoder_options: EncoderOptions,
    pub network: Value,
    pub grid: Option<GridSpec>,
    #[serde(default)]
    pub utility: crate::ai::utility::Options,
    pub search: Search,
    pub training: Training,
    pub evaluation: Option<Evaluation>,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Search {
    pub teacher_policy: TeacherPolicy,
    pub games: usize,
    pub max_events: usize,
    #[serde(flatten)]
    pub player: PlayerOptions,
    #[serde(flatten)]
    pub plan: SelfPlay,
}

#[derive(Serialize, Deserialize, Clone, Copy, PartialEq)]
#[serde(rename_all = "lowercase")]
pub enum TeacherPolicy {
    Fixed,
    Latest,
    Promoted,
}

#[derive(Serialize, Deserialize, Clone, Copy, PartialEq)]
#[serde(rename_all = "lowercase")]
pub enum SampleBy {
    Game,
    Decision,
}

#[derive(Clone, Copy, Default, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct GridAugmentation {
    pub orientation: bool,
    pub translation: bool,
}

impl GridAugmentation {
    pub fn enabled(self) -> bool {
        self.orientation || self.translation
    }
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Training {
    pub steps: usize,
    pub batch: usize,
    pub saves_every: std::num::NonZeroUsize,
    pub min_rows: usize,
    pub taper_window_scale: f64,
    pub taper_window_exponent: f64,
    pub expand_window_per_row: f64,
    pub samples_per_fresh: f64,
    #[serde(default)]
    pub optimizer: Optimizer,
    pub learning_rate: f64,
    pub gradient_clip: f64,
    pub weight_decay: f64,
    pub bias_decay: f64,
    pub decay: f64,
    pub average_decay: f64,
    pub policy_log_factor: f64,
    pub policy_weight: f64,
    pub ownership: f64,
    pub validation: f64,
    pub sample_by: SampleBy,
    pub value_targets: ValueTargets,
    /// Final, long, medium and short coefficients for separate outcome heads.
    pub separate_value_weights: [f64; 4],
    pub scalar_score_weight: f64,
    #[serde(rename = "scorePDF")]
    pub score_pdf: f64,
    #[serde(rename = "scoreCDF")]
    pub score_cdf: f64,
    #[serde(rename = "scoreMarginPDF")]
    pub score_margin_pdf: f64,
    #[serde(rename = "scoreMarginCDF")]
    pub score_margin_cdf: f64,
    #[serde(default = "default_horizons")]
    pub temporal_horizons: [f64; 3],
    pub auxiliary_targets: Option<AuxiliaryTargets>,
    pub grid_augmentation: GridAugmentation,
}

impl Training {
    fn requested_heads(&self) -> NetworkHeads {
        NetworkHeads {
            horizons: self.temporal_horizons,
            temporal: self.value_targets == ValueTargets::Separate,
            scalar_score: self.scalar_score_weight > 0.,
            score_distribution: self.score_pdf > 0. || self.score_cdf > 0.,
            ..self
                .auxiliary_targets
                .as_ref()
                .map(NetworkHeads::auxiliary)
                .unwrap_or_default()
        }
    }

    pub fn heads(&self, contract: &Contract) -> NetworkHeads {
        self.requested_heads().for_outputs(&contract.layout.outputs)
    }
}

fn defaults(section: &mut Value, defaults: Value) -> Result<()> {
    let fields = section
        .as_object_mut()
        .ok_or("Expected a settings object.")?;
    for (key, value) in defaults.as_object().unwrap() {
        fields.entry(key).or_insert_with(|| value.clone());
    }
    Ok(())
}

impl Settings {
    /// Resolve the same source generator and pair quotas for an original
    /// training JSON and a saved manifest, without starting a learner.
    pub fn for_sources(
        data: &mut Value,
        overrides: &super::runner::cli::GeneratorArgs,
    ) -> Result<Option<(Pool, Description)>> {
        let saved = data.get("settings").is_some();
        let mut settings = if saved {
            serde_json::from_value::<super::Run>(data.take())
                .map_err(|e| format!("Invalid training run: {e}"))?
                .settings
        } else if data.get("sources").is_some() && data.get("evaluation").is_some() {
            Self::from_config(data.take())?
        } else {
            return Ok(None);
        };
        settings.apply_generation(overrides)?;
        if let Some(gate) = &mut settings.evaluation {
            gate.validate(settings.sources.alternatives().len())?;
        }
        Ok(Some((
            settings.pool()?,
            Description {
                encoder: settings.encoder,
                encoder_options: settings.encoder_options,
                grid: settings.grid,
                utility: settings.utility,
                matcher: if saved {
                    MatcherInput::Model(settings.game_config_matcher)
                } else {
                    MatcherInput::Declaration(settings.game_config_matcher)
                },
            },
        )))
    }

    pub(super) fn from_config(mut data: Value) -> Result<Self> {
        if !data.is_object() || data.get("evaluation").is_none() {
            return Err("Specify an evaluation object or null in the run settings.".into());
        }
        if data["modelSeed"].is_null() {
            data["modelSeed"] = data["seed"].clone();
        }
        let search = &mut data["search"];
        let visits = serde_json::from_value(search["visits"].clone())
            .map_err(|_| "Expected a positive integer for search.visits.")?;
        defaults(
            search,
            json!({
                "maxEvents":10000, "teacherPolicy":"latest",
                "opening":0, "exploration":{}, "puct":{}, "utility":{}, "sampling":{},
                "cheapProbability":SelfPlay::DEFAULT_CHEAP_PROBABILITY,
                "cheapVisits":SelfPlay::default_cheap_visits(visits)
            }),
        )?;
        defaults(&mut search["exploration"], json!(Exploration::default()))?;
        defaults(&mut search["puct"], json!(Puct::SELF_PLAY))?;
        let cheap = serde_json::from_value(search["cheapVisits"].clone())
            .map_err(|_| "Expected a positive integer for search.cheapVisits.")?;
        defaults(&mut search["sampling"], json!(Sampling::new(cheap)))?;
        let training = &mut data["training"];
        // SGD adds L2 to the gradient. AdamW applies decay directly to the weights.
        let weight_decay = match training
            .get("optimizer")
            .map(Optimizer::deserialize)
            .transpose()?
            .unwrap_or_default()
        {
            Optimizer::Sgd => 0.00003,
            Optimizer::AdamW => 0.005,
        };
        defaults(
            training,
            json!({
                "savesEvery":8,
                "minRows":2048, "taperWindowScale":50000., "taperWindowExponent":0.65,
                "expandWindowPerRow":0.4,
                "learningRate":0.001, "gradientClip":0.01,
                "weightDecay":weight_decay, "biasDecay":0.,
                "decay":1., "averageDecay":0.98,
                "policyLogFactor":8., "policyWeight":1., "ownership":1.,
                "validation":0.15, "sampleBy":"decision",
                "valueTargets":"separate", "separateValueWeights":[0.25, 0.25, 0.25, 0.25],
                "scalarScoreWeight":0., "scorePDF":0.02, "scoreCDF":0.02,
                "scoreMarginPDF":0.02, "scoreMarginCDF":0.02,
                "auxiliaryTargets":{}, "gridAugmentation":{}
            }),
        )?;
        defaults(
            &mut training["gridAugmentation"],
            json!(GridAugmentation::default()),
        )?;
        if !data["grid"].is_null() {
            defaults(&mut data["grid"], json!({"embedScale":1.0, "connPx":0}))?;
        }
        if !data["evaluation"].is_null() {
            let gate = &mut data["evaluation"];
            defaults(
                gate,
                json!({"opening":4, "confidencePenalty":0., "reuseOpenings":true}),
            )?;
            if gate["pairsBySource"].is_null() {
                gate["pairsBySource"] = json!([]);
            } else if gate["pairsBySource"].as_array().is_some_and(Vec::is_empty) {
                return Err("Allocate at least one pair per source.".into());
            }
        }
        serde_json::from_value(data).map_err(|e| format!("Invalid run settings: {e}").into())
    }

    pub fn load(path: &Path, args: &Args, offline: bool) -> Result<Self> {
        let mut data = read_config(path)?;
        args.apply(&mut data)?;
        let mut cfg = Self::from_config(data)?;
        cfg.apply_generation(&args.generation)?;
        cfg.validate(offline)?;
        Ok(cfg)
    }

    pub(super) fn validate(&mut self, offline: bool) -> Result<()> {
        let t = &self.training;
        let s = &self.search;
        s.plan.validate()?;
        if s.plan.cheap_probability == 1. && s.plan.sampling.cheap_search_target_weight == 0. {
            return Err("Training needs a nonzero probability of full searches or positive cheap search weight.".into());
        }
        if [s.games, s.max_events, t.steps, t.batch].contains(&0) {
            return Err("Expected positive game counts, limits and batch size.".into());
        }
        if t.min_rows == 0
            || t.taper_window_scale <= 0.
            || t.taper_window_exponent <= 0.
            || t.expand_window_per_row < 0.
        {
            return Err("minRows, taperWindowScale and taperWindowExponent must be positive. expandWindowPerRow must be nonnegative.".into());
        }
        if !t.gradient_clip.is_finite() || t.gradient_clip <= 0. {
            return Err("training.gradientClip must be finite and positive.".into());
        }
        if !t.policy_log_factor.is_finite() || t.policy_log_factor <= 1. {
            return Err("training.policyLogFactor must be finite and greater than 1.".into());
        }
        if t.separate_value_weights
            .iter()
            .any(|w| !w.is_finite() || *w < 0.)
        {
            return Err("training.separateValueWeights requires finite nonnegative weights in final, long, medium, short order.".into());
        }
        if let Some(targets) = &t.auxiliary_targets {
            targets.validate()?;
        }
        let [long, medium, short] = t.temporal_horizons;
        if !(long.is_finite() && long >= medium && medium >= short && short >= 0.) {
            return Err("training.temporalHorizons requires nonnegative coefficients in long, medium, short order.".into());
        }
        for (name, value) in [
            ("policyWeight", t.policy_weight),
            ("scalarScoreWeight", t.scalar_score_weight),
            ("scorePDF", t.score_pdf),
            ("scoreCDF", t.score_cdf),
            ("scoreMarginPDF", t.score_margin_pdf),
            ("scoreMarginCDF", t.score_margin_cdf),
            ("weightDecay", t.weight_decay),
            ("biasDecay", t.bias_decay),
        ] {
            if !value.is_finite() || value < 0. {
                return Err(format!("training.{name} must be finite and nonnegative.").into());
            }
        }
        if !(0.0..1.).contains(&t.validation)
            || !(0.0..1.).contains(&t.average_decay)
            || t.decay <= 0.
            || t.decay > 1.
            || t.samples_per_fresh <= 0.
            || t.learning_rate <= 0.
            || t.ownership < 0.
        {
            return Err("Invalid training weights, sample limit, validation fraction or learning rate settings.".into());
        }
        if let Some(grid) = &self.grid {
            grid.shape()?;
        } else if t.grid_augmentation.enabled() {
            return Err("training.gridAugmentation requires a grid.".into());
        }
        if let Some(gate) = &mut self.evaluation {
            gate.validate(self.sources.alternatives().len())?;
        } else if !offline && s.teacher_policy == TeacherPolicy::Promoted {
            return Err("The promoted teacher policy requires evaluation.".into());
        }
        Ok(())
    }

    pub(super) fn resolve_players(&mut self, game: &str) -> Result<()> {
        self.search.player = crate::with_game_kind(game, &self.search.player)?;
        if let Some(evaluation) = &mut self.evaluation {
            for player in evaluation.players_mut() {
                *player = crate::with_game_kind(game, &*player)?;
            }
        }
        Ok(())
    }

    fn apply_generation(&mut self, args: &super::runner::cli::GeneratorArgs) -> crate::Result<()> {
        args.apply(self.sources.alternatives_mut())?;
        if let Some(sources) = self.evaluation.as_mut().and_then(|e| e.sources.as_mut()) {
            args.apply(sources)?;
        }
        Ok(())
    }

    pub fn pool(&self) -> crate::Result<Pool> {
        let pool = Pool::new(&self.sources)?;
        match &self.evaluation {
            Some(gate) => pool.with_pairs(gate.sources.as_deref(), &gate.pairs_by_source),
            None => Ok(pool),
        }
    }

    pub fn encoder(&self) -> EncoderArgs {
        EncoderArgs::new(self.encoder.clone(), self.encoder_options.clone())
    }
}

#[cfg(test)]
#[test]
fn go_starters_define_search_modes_and_future_action_weights() {
    use crate::ai::PuctMode::{Flat, Sequential};
    for (source, mode) in [
        (include_str!("../../../../training/go-run.json"), Sequential),
        (
            include_str!("../../../../training/go-cnn-run.json"),
            Sequential,
        ),
        (include_str!("../../../../training/go-mixed-run.json"), Flat),
    ] {
        let mut data: Value = serde_json::from_str(source).unwrap();
        let settings = Settings::from_config(data.clone()).unwrap();
        assert_eq!(settings.search.player.puct.mode, mode);
        let training = settings.training;
        let heads = training.requested_heads();
        let targets = training.auxiliary_targets.unwrap();
        let weights = json!(targets);
        assert_eq!(weights["futureActions"], json!([0.2, 0.1]));
        assert_eq!(weights["softPolicy"], 8.);
        assert_eq!(weights["softFutureActions"], json!([1.6, 0.8]));
        assert!(heads.soft_policy);
        assert_eq!((heads.future_actions, heads.soft_future_actions), (2, 2));
        data["training"]["auxiliaryTargets"]["futureActions"] = json!(1);
        assert!(Settings::from_config(data).is_err());
    }
}

#[cfg(test)]
#[test]
fn training_defaults_do_not_depend_on_iteration_size() {
    let mut data: Value =
        serde_json::from_str(include_str!("../../../../training/go-run.json")).unwrap();
    data["search"] = json!({"games":3, "visits":600});
    data["training"] = json!({"steps":1, "batch":2, "samplesPerFresh":1});
    let cfg = Settings::from_config(data.clone()).unwrap();
    assert_eq!(cfg.search.player.puct, Puct::SELF_PLAY);
    assert_eq!(cfg.search.plan.cheap_visits, 100);
    assert_eq!(cfg.search.plan.cheap_probability, 0.75);
    let sampling = cfg.search.plan.sampling;
    assert!(sampling.reduce_visits && !sampling.use_search_value_surprise);
    assert_eq!(
        (
            sampling.reduce_visits_threshold,
            sampling.reduce_visits_threshold_lookback,
            sampling.reduced_visits_min,
            sampling.reduced_visits_weight
        ),
        (0.9, 3, 100, 0.1)
    );
    assert_eq!(
        (
            sampling.cheap_search_target_weight,
            sampling.policy_surprise_data_weight,
            sampling.value_surprise_data_weight
        ),
        (0., 0.5, 0.1)
    );
    let t = cfg.training;
    assert_eq!(t.saves_every.get(), 8);
    assert_eq!(t.min_rows, 2048);
    assert_eq!(
        (
            t.taper_window_scale,
            t.taper_window_exponent,
            t.expand_window_per_row
        ),
        (50000., 0.65, 0.4)
    );
    assert_eq!(t.policy_log_factor, 8.);
    assert_eq!(t.gradient_clip, 0.01);
    assert_eq!(t.policy_weight, 1.);
    assert_eq!(
        (t.scalar_score_weight, t.score_pdf, t.score_cdf),
        (0., 0.02, 0.02)
    );
    assert_eq!(t.separate_value_weights, [0.25; 4]);
    assert_eq!(t.temporal_horizons, [0.176, 0.056, 0.016]);
    let heads = t.requested_heads();
    assert!(!heads.scalar_score);
    assert_eq!(heads.future_action_count(), 0);
    assert!(!heads.soft_policy);
    assert_eq!(heads.future_plies, [8, 32]);
    assert!(heads.temporal_score && heads.score_distribution && heads.variance_time);
    assert!(!heads.utility);
    assert!(!t.grid_augmentation.enabled());
    assert!(t.optimizer == Optimizer::Sgd);
    assert_eq!((t.weight_decay, t.bias_decay), (0.00003, 0.));
    assert_eq!((t.learning_rate, t.decay, t.ownership), (0.001, 1., 1.));
    assert!(t.sample_by == SampleBy::Decision && t.value_targets == ValueTargets::Separate);
    data["training"]["optimizer"] = json!("adamw");
    let adam = Settings::from_config(data).unwrap().training;
    assert!(adam.optimizer == Optimizer::AdamW);
    assert_eq!(adam.weight_decay, 0.005);
}
