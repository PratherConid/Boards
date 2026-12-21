//! Resolved training settings. Player search options use the runner's plan
//! directly. Only the network factory interprets architecture parameters.
mod evaluation;
use evaluation::Evaluation;

use super::{
    cli::Args,
    files,
    runner::{
        encoding::EncoderArgs,
        game_record::PolicyTarget,
        plan::{SearchPlan, SelfPlay},
        python::{Session, ValueTargets},
        recipes::{game_id, Declaration},
    },
    Result,
};
use crate::ai::{grid::GridSpec, model::EncoderOptions, selfplay::Exploration};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{collections::BTreeMap, path::Path};

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Settings {
    pub seed: u64,
    pub model_seed: u64,
    pub sources: Vec<Declaration>,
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

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Training {
    pub steps: usize,
    pub batch: usize,
    pub min_rows: usize,
    pub taper_window_scale: f64,
    pub taper_window_exponent: f64,
    pub expand_window_per_row: f64,
    pub samples_per_fresh: f64,
    pub learning_rate: f64,
    pub decay: f64,
    pub average_decay: f64,
    pub ownership: f64,
    pub surprise: bool,
    pub validation: f64,
    pub sample_by: SampleBy,
    pub family_weights: BTreeMap<String, f64>,
    #[serde(rename = "cacheMiB")]
    pub cache_mib: usize,
    pub policy_target: PolicyTarget,
    pub value_targets: ValueTargets,
    pub augment_grid: bool,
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
                "opening":0, "exploration":{},
                "cheapProbability":SelfPlay::DEFAULT_CHEAP_PROBABILITY,
                "cheapVisits":SelfPlay::default_cheap_visits(visits)
            }),
        )?;
        defaults(&mut search["exploration"], json!(Exploration::default()))?;
        defaults(
            &mut data["training"],
            json!({
                "minRows":2048, "taperWindowScale":50000., "taperWindowExponent":0.65,
                "expandWindowPerRow":0.4,
                "learningRate":0.001, "decay":0.998, "averageDecay":0.98, "ownership":1., "surprise":false,
                "validation":0.15, "sampleBy":"decision", "familyWeights":{}, "cacheMiB":256,
                "policyTarget":"lcb", "valueTargets":"blend", "augmentGrid":false
            }),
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

    pub fn load(path: &Path, args: &Args, session: &mut Session, offline: bool) -> Result<Self> {
        let mut data = files::read(path)?;
        args.apply(&mut data)?;
        let mut cfg = Self::from_config(data)?;
        let base = path.parent().unwrap();
        for recipe in cfg.sources.iter_mut().map(|s| &mut s.recipe) {
            if let Some(file) = recipe.as_str() {
                *recipe = files::read(&base.join(file))?;
            }
        }
        cfg.validate(offline)?;
        cfg.utility = crate::ai::utility::resolve(game_id(&cfg.sources[0].recipe)?, &cfg.utility)?;
        cfg.network = session.resolve(
            &cfg.network,
            cfg.grid.as_ref(),
            cfg.training.ownership > 0.,
            cfg.training.value_targets == ValueTargets::Separate,
        )?;
        Ok(cfg)
    }

    pub(super) fn validate(&mut self, offline: bool) -> Result<()> {
        let t = &self.training;
        let s = &self.search;
        SearchPlan::SelfPlay(s.plan).validate()?;
        if s.plan.cheap_probability == 1. {
            return Err("Training needs a nonzero probability of full searches.".into());
        }
        if self.sources.is_empty()
            || [s.games, s.max_events, t.steps, t.batch, t.cache_mib].contains(&0)
            || t.cache_mib > usize::MAX >> 20
        {
            return Err(
                "Expected sources, positive game counts, limits, batch and training cache size."
                    .into(),
            );
        }
        if t.min_rows == 0
            || t.taper_window_scale <= 0.
            || t.taper_window_exponent <= 0.
            || t.expand_window_per_row < 0.
        {
            return Err("minRows, taperWindowScale and taperWindowExponent must be positive. expandWindowPerRow must be nonnegative.".into());
        }
        if !(0.0..1.).contains(&t.validation)
            || !(0.0..1.).contains(&t.average_decay)
            || t.decay <= 0.
            || t.decay > 1.
            || t.samples_per_fresh <= 0.
            || t.learning_rate <= 0.
            || t.ownership < 0.
            || t.family_weights.values().any(|w| *w <= 0.)
        {
            return Err("Invalid training weights, sample limit, validation fraction or learning rate settings.".into());
        }
        if let Some(grid) = &self.grid {
            grid.shape()?;
        } else if t.augment_grid {
            return Err("augmentGrid requires a grid.".into());
        }
        if let Some(gate) = &mut self.evaluation {
            gate.validate(self.sources.len())?;
        } else if !offline && s.teacher_policy == TeacherPolicy::Promoted {
            return Err("The promoted teacher policy requires evaluation.".into());
        }
        Ok(())
    }

    pub fn encoder(&self) -> EncoderArgs {
        EncoderArgs::new(self.encoder.clone(), self.encoder_options.clone())
    }
}

#[cfg(test)]
#[test]
fn training_defaults_do_not_depend_on_iteration_size() {
    let mut data: Value =
        serde_json::from_str(include_str!("../../../../training/go-run.json")).unwrap();
    data["search"] = json!({"games":3, "visits":600});
    data["training"] = json!({"steps":1, "batch":2, "samplesPerFresh":1});
    let cfg = Settings::from_config(data).unwrap();
    assert_eq!(cfg.search.plan.cheap_visits, 100);
    assert_eq!(cfg.search.plan.cheap_probability, 0.75);
    let t = cfg.training;
    assert_eq!(t.min_rows, 2048);
    assert_eq!(
        (
            t.taper_window_scale,
            t.taper_window_exponent,
            t.expand_window_per_row
        ),
        (50000., 0.65, 0.4)
    );
    assert_eq!((t.learning_rate, t.decay, t.ownership), (0.001, 0.998, 1.));
    assert!(t.sample_by == SampleBy::Decision && t.value_targets == ValueTargets::Blend);
}
