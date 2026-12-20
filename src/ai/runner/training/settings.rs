//! Frozen training settings. Player search options use the runner's plan
//! directly. Only the network factory interprets architecture parameters.
mod evaluation;
use evaluation::Evaluation;

use super::{
    cli::Args,
    files,
    runner::{
        encoding::EncoderArgs,
        plan::{SearchPlan, SelfPlay},
        python::{Session, ValueTargets},
        recipes::Declaration,
    },
    Result,
};
use crate::ai::{grid::GridSpec, model::EncoderOptions, selfplay::Exploration};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{collections::BTreeMap, ops::Range, path::Path};

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Settings {
    pub seed: u64,
    pub model_seed: u64,
    pub sources: Vec<Declaration>,
    #[serde(default)]
    pub alternatives: Vec<Value>,
    pub encoder: String,
    #[serde(default)]
    pub encoder_options: EncoderOptions,
    pub network: Value,
    pub grid: Option<GridSpec>,
    pub search: Search,
    pub training: Training,
    pub evaluation: Option<Evaluation>,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Search {
    pub teacher_policy: TeacherPolicy,
    pub initial_games: usize,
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

impl Search {
    pub fn indices(&self, iteration: usize) -> Result<Range<usize>> {
        if iteration == 1 {
            return Ok(0..self.initial_games);
        }
        let offset = |i: usize| {
            self.games
                .checked_mul(i)
                .and_then(|x| self.initial_games.checked_add(x))
                .ok_or("Task index overflow.")
        };
        Ok(offset(iteration - 2)?..offset(iteration - 1)?)
    }
}

#[derive(Serialize, Deserialize, Clone, Copy, PartialEq)]
#[serde(rename_all = "lowercase")]
pub enum PolicyTarget {
    Raw,
    Pruned,
    Lcb,
}

#[derive(Serialize, Deserialize, Clone, Copy, PartialEq)]
#[serde(rename_all = "lowercase")]
pub enum SplitBy {
    Game,
    Topology,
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
    pub window_games: usize,
    pub samples_per_fresh: f64,
    pub learning_rate: f64,
    pub decay: f64,
    pub average_decay: f64,
    pub ownership: f64,
    pub surprise: bool,
    pub validation: f64,
    pub split_by: SplitBy,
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
    pub fn load(path: &Path, args: &Args, session: &mut Session, offline: bool) -> Result<Self> {
        let mut data: Value = files::read(path)?;
        if !data.is_object() || data.get("evaluation").is_none() {
            return Err("Specify an evaluation object or null in the run settings.".into());
        }
        args.apply(&mut data)?;
        if data["modelSeed"].is_null() {
            data["modelSeed"] = data["seed"].clone();
        }
        let search = &mut data["search"];
        let games = search["games"].clone();
        defaults(
            search,
            json!({"initialGames":games, "maxEvents":10000, "teacherPolicy":"latest",
            "opening":0, "cheapProbability":0., "cheapVisits":1, "exploration":{}}),
        )?;
        defaults(&mut search["exploration"], json!(Exploration::default()))?;
        defaults(
            &mut data["training"],
            json!({
                "learningRate":0.002, "decay":1., "averageDecay":0.98, "ownership":0., "surprise":false,
                "validation":0.15, "splitBy":"game", "sampleBy":"game", "familyWeights":{}, "cacheMiB":256,
                "policyTarget":"lcb", "valueTargets":"terminal", "augmentGrid":false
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
        let mut cfg: Self =
            serde_json::from_value(data).map_err(|e| format!("Invalid run settings: {e}"))?;
        let base = path.parent().unwrap();
        for recipe in cfg
            .sources
            .iter_mut()
            .map(|s| &mut s.recipe)
            .chain(&mut cfg.alternatives)
        {
            if let Some(file) = recipe.as_str() {
                *recipe = files::read(&base.join(file))?;
            }
        }
        cfg.validate(offline)?;
        cfg.network = session.resolve(
            &cfg.network,
            cfg.grid.as_ref(),
            cfg.training.ownership > 0.,
            cfg.training.value_targets == ValueTargets::Separate,
        )?;
        Ok(cfg)
    }

    fn validate(&mut self, offline: bool) -> Result<()> {
        let t = &self.training;
        let s = &self.search;
        SearchPlan::SelfPlay(s.plan).validate()?;
        if s.plan.cheap_probability == 1. {
            return Err("Training needs a nonzero probability of full searches.".into());
        }
        if self.sources.is_empty()
            || [
                s.initial_games,
                s.games,
                s.max_events,
                t.steps,
                t.batch,
                t.window_games,
                t.cache_mib,
            ]
            .contains(&0)
            || t.cache_mib > usize::MAX >> 20
        {
            return Err(
                "Expected sources, positive game counts, limits, batch and training cache size."
                    .into(),
            );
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

    /// Matching accepts explicit alternatives, but the training scheduler
    /// samples only the declared sources.
    pub fn model_sources(&self) -> Vec<Declaration> {
        self.sources
            .iter()
            .cloned()
            .chain(self.alternatives.iter().cloned().map(Declaration::single))
            .collect()
    }
}
