//! A command-line override changes only its own field. Omitted options keep
//! the run's settings, including during a resume without the original config.
use super::{
    runner::{
        cli::{
            fields, ExplorationArgs, GeneratorArgs, PuctArgs, SamplingArgs, SearchUtilityArgs,
            UtilityArgs,
        },
        encoding::GoInputs,
        learner::{Optimizer, ValueTargets},
        runtime::Runtime,
    },
    Result,
};
use serde_json::{json, Value};
use std::path::PathBuf;

#[derive(clap::Args)]
#[command(mut_arg("batch_size", |a| a.default_value("16")))]
pub struct Args {
    /// Run directory inside Boards.
    #[arg(long, value_name = "DIR")]
    pub run: PathBuf,
    /// Settings file for a new run.
    #[arg(long, value_name = "FILE", required_unless_present = "resume")]
    pub config: Option<PathBuf>,
    /// Continue from run.json and the latest checkpoint in --run.
    #[arg(long, conflicts_with_all = ["config", "warm_start", "retrain", "retrain_window", "GoInputs",
        "UtilityArgs", "TargetArgs", "AuxiliaryArgs", "GeneratorArgs"])]
    pub resume: bool,
    /// Initialize the learner and first teacher from supplied weights.
    #[arg(long, value_name = "WEIGHTS.pt")]
    pub warm_start: Option<PathBuf>,
    /// Train once on the union of these JSONL trajectories and any selected windows.
    #[arg(long, num_args = 1.., value_name = "DATA", conflicts_with = "GeneratorArgs")]
    pub retrain: Vec<PathBuf>,
    /// Import a run’s training and validation window at a committed iteration. Repeatable.
    #[arg(long, num_args = 2, action = clap::ArgAction::Append, value_names = ["RUN", "ITERATION"], conflicts_with = "GeneratorArgs")]
    pub retrain_window: Vec<PathBuf>,
    /// Total iterations to complete, including any previously committed.
    #[arg(long, default_value = "1", value_name = "N")]
    pub iterations: std::num::NonZeroUsize,
    /// 0 hides progress, 1 reports games and training, 2 or higher adds inference statistics.
    #[arg(long, default_value_t = 1, value_name = "N")]
    pub verbosity: u8,
    /// Seconds between progress reports during long games and optimizer updates.
    #[arg(long, default_value = "30", value_name = "N")]
    pub progress_seconds: std::num::NonZeroU64,
    #[command(flatten)]
    pub runtime: Runtime,
    #[command(flatten)]
    pub(super) generation: GeneratorArgs,
    #[command(flatten)]
    training: Option<TrainingArgs>,
    #[command(flatten)]
    replay: Option<ReplayArgs>,
    #[command(flatten, next_help_heading = "Learner inputs")]
    inputs: Option<GoInputs>,
    #[command(flatten)]
    search: Option<SearchArgs>,
    #[command(flatten)]
    puct: Option<PuctArgs>,
    #[command(flatten)]
    search_utility: Option<SearchUtilityArgs>,
    #[command(flatten)]
    exploration: Option<ExplorationArgs>,
    #[command(flatten)]
    sampling: Option<SamplingArgs>,
    #[command(flatten)]
    targets: Option<TargetArgs>,
    #[command(flatten)]
    auxiliary: Option<AuxiliaryArgs>,
    #[command(flatten)]
    utility: Option<UtilityArgs>,
}

#[derive(clap::Args, serde::Serialize)]
#[serde(rename_all = "camelCase")]
#[command(next_help_heading = "Self-play replay window")]
struct ReplayArgs {
    /// Training rows required before the first update and initial window size (2048).
    #[arg(long, value_name = "N")]
    #[serde(skip_serializing_if = "Option::is_none")]
    min_rows: Option<std::num::NonZeroUsize>,
    /// Row scale of the power-law taper (50000).
    #[arg(long)]
    #[serde(skip_serializing_if = "Option::is_none")]
    taper_window_scale: Option<f64>,
    /// Exponent of the replay window growth curve (0.65).
    #[arg(long)]
    #[serde(skip_serializing_if = "Option::is_none")]
    taper_window_exponent: Option<f64>,
    /// Initial growth per extra training row (0.4). Zero keeps the window fixed.
    #[arg(long)]
    #[serde(skip_serializing_if = "Option::is_none")]
    expand_window_per_row: Option<f64>,
}

#[derive(clap::Args, serde::Serialize)]
#[serde(rename_all = "camelCase")]
#[command(next_help_heading = "Training and checkpoints")]
struct TrainingArgs {
    /// Keep a model every N iterations and at --iterations (default 8).
    #[arg(long, value_name = "N")]
    #[serde(skip_serializing_if = "Option::is_none")]
    saves_every: Option<std::num::NonZeroUsize>,
    /// Optimizer for a new run. Defaults to SGD with momentum 0.9.
    #[arg(long, value_enum, conflicts_with = "resume")]
    #[serde(skip_serializing_if = "Option::is_none")]
    optimizer: Option<Optimizer>,
    /// Learning rate for the next update. Decay continues from this rate.
    #[arg(long = "lr", value_name = "RATE")]
    #[serde(skip_serializing_if = "Option::is_none")]
    learning_rate: Option<f64>,
    /// Cap the global gradient L2 norm at this coefficient times sqrt(trainable parameter count).
    #[arg(long, value_name = "COEFFICIENT")]
    #[serde(skip_serializing_if = "Option::is_none")]
    gradient_clip: Option<f64>,
    /// Decay for weights, including convolution kernels and normalization scales.
    #[arg(long, value_name = "RATE")]
    #[serde(skip_serializing_if = "Option::is_none")]
    weight_decay: Option<f64>,
    /// Decay for additive biases (default 0).
    #[arg(long, value_name = "RATE")]
    #[serde(skip_serializing_if = "Option::is_none")]
    bias_decay: Option<f64>,
    /// Decisions per optimizer batch, independent of inference --batch-size.
    #[arg(long = "training-batch", value_name = "N")]
    #[serde(skip_serializing_if = "Option::is_none")]
    batch: Option<std::num::NonZeroUsize>,
    /// Divide current and future policy losses by ln(T) (default 8, must exceed 1).
    #[arg(long, value_name = "T")]
    #[serde(skip_serializing_if = "Option::is_none")]
    policy_log_factor: Option<f64>,
    /// Multiply the current policy loss only (default 1).
    #[arg(long, value_name = "WEIGHT")]
    #[serde(skip_serializing_if = "Option::is_none")]
    policy_weight: Option<f64>,
}

#[derive(clap::Args, serde::Serialize)]
#[serde(rename_all = "camelCase")]
#[command(next_help_heading = "Training targets")]
struct TargetArgs {
    /// Value supervision for the learner (default separate).
    #[arg(long, value_enum)]
    #[serde(skip_serializing_if = "Option::is_none")]
    value_targets: Option<ValueTargets>,
    /// Separate outcome loss weights (default 0.25 each). The weighted terms are summed.
    #[arg(long, value_names = ["FINAL", "LONG", "MEDIUM", "SHORT"], num_args = 4)]
    #[serde(skip_serializing_if = "Vec::is_empty")]
    separate_value_weights: Vec<f64>,
    /// Go direct score regression weight. Zero predicts the mean of each seat's distribution.
    #[arg(long, value_name = "WEIGHT")]
    #[serde(skip_serializing_if = "Option::is_none")]
    scalar_score_weight: Option<f64>,
    /// Go per-seat score distribution cross-entropy weight (default 0.02).
    #[arg(long)]
    #[serde(rename = "scorePDF", skip_serializing_if = "Option::is_none")]
    score_pdf: Option<f64>,
    /// Go per-seat score distribution cumulative loss weight (default 0.02).
    #[arg(long)]
    #[serde(rename = "scoreCDF", skip_serializing_if = "Option::is_none")]
    score_cdf: Option<f64>,
    /// Go pairwise score margin cross-entropy weight (default 0.02).
    #[arg(long)]
    #[serde(rename = "scoreMarginPDF", skip_serializing_if = "Option::is_none")]
    score_margin_pdf: Option<f64>,
    /// Go pairwise score margin cumulative loss weight (default 0.02).
    #[arg(long)]
    #[serde(rename = "scoreMarginCDF", skip_serializing_if = "Option::is_none")]
    score_margin_cdf: Option<f64>,
    /// Coefficients for outcome and score targets, from long to short.
    #[arg(long, value_names = ["LONG", "MEDIUM", "SHORT"], num_args = 3)]
    #[serde(skip_serializing_if = "Vec::is_empty")]
    temporal_horizons: Vec<f64>,
    /// Replace training.auxiliaryTargets with a JSON object, or null to disable the extra targets.
    #[arg(long, value_name = "JSON", value_parser = super::runner::cli::parse_json::<Value>)]
    #[serde(skip_serializing_if = "Option::is_none")]
    auxiliary_targets: Option<Value>,
}

#[derive(clap::Args, serde::Serialize)]
#[serde(rename_all = "camelCase")]
#[command(next_help_heading = "Training targets")]
struct AuxiliaryArgs {
    /// Search policy weights for subsequent non-forced choices, e.g. [0.2,0.1]. Use [] to disable.
    #[arg(long, value_name = "JSON", value_parser = super::runner::cli::parse_json::<Box<[f64]>>)]
    #[serde(skip_serializing_if = "Option::is_none")]
    future_actions: Option<Box<[f64]>>,
    /// Weight for the softened current policy. Use 0 to disable.
    #[arg(long = "soft-policy-weight", value_name = "WEIGHT")]
    #[serde(skip_serializing_if = "Option::is_none")]
    soft_policy: Option<f64>,
    /// Softened search policy weights for subsequent non-forced choices. Use [] to disable.
    #[arg(long, value_name = "JSON", value_parser = super::runner::cli::parse_json::<Box<[f64]>>)]
    #[serde(skip_serializing_if = "Option::is_none")]
    soft_future_actions: Option<Box<[f64]>>,
}

#[derive(clap::Args, serde::Serialize)]
#[serde(rename_all = "camelCase")]
#[command(next_help_heading = "Self-play")]
struct SearchArgs {
    /// Target completions per iteration. Games finishing on the last ply count too.
    #[arg(long = "games-per-iteration", value_name = "N")]
    #[serde(skip_serializing_if = "Option::is_none")]
    games: Option<usize>,
    /// Visits for a full search.
    #[arg(long = "full-visits", value_name = "N")]
    #[serde(skip_serializing_if = "Option::is_none")]
    visits: Option<u32>,
    /// Visits for a cheap search. Defaults to 100, capped at the full budget.
    #[arg(long)]
    #[serde(skip_serializing_if = "Option::is_none")]
    cheap_visits: Option<u32>,
    /// Probability of choosing the cheap visit budget. Defaults to 0.75.
    #[arg(long)]
    #[serde(skip_serializing_if = "Option::is_none")]
    cheap_probability: Option<f64>,
}

impl Args {
    pub fn offline(&self) -> bool {
        !self.retrain.is_empty() || !self.retrain_window.is_empty()
    }

    pub fn learning_rate(&self) -> Option<f64> {
        self.training.as_ref()?.learning_rate
    }

    pub fn check_offline(&self, offline: bool) -> Result<()> {
        if offline
            && (self.iterations.get() != 1
                || self.search.is_some()
                || self.puct.is_some()
                || self.search_utility.is_some()
                || self.exploration.is_some()
                || self.sampling.is_some()
                || self.replay.is_some())
        {
            return Err(
                "Retraining uses one frozen dataset and does not accept self-play settings.".into(),
            );
        }
        Ok(())
    }

    pub fn apply(&self, settings: &mut Value) -> Result<()> {
        fn apply_group(
            parent: &mut Value,
            key: &str,
            group: &Option<impl serde::Serialize>,
        ) -> Result<()> {
            if let Some(flags) = group {
                parent
                    .as_object_mut()
                    .ok_or("Expected a settings object.")?
                    .entry(key)
                    .or_insert_with(|| json!({}))
                    .as_object_mut()
                    .ok_or_else(|| format!("Expected an object for {key}."))?
                    .extend(fields(flags));
            }
            Ok(())
        }
        if !settings.is_object() {
            return Err("Expected a settings object.".into());
        }
        apply_group(settings, "encoderOptions", &self.inputs)?;
        apply_group(settings, "utility", &self.utility)?;
        apply_group(settings, "search", &self.search)?;
        apply_group(&mut settings["search"], "utility", &self.search_utility)?;
        apply_group(&mut settings["search"], "puct", &self.puct)?;
        apply_group(&mut settings["search"], "exploration", &self.exploration)?;
        apply_group(&mut settings["search"], "sampling", &self.sampling)?;
        apply_group(settings, "training", &self.targets)?;
        apply_group(settings, "training", &self.replay)?;
        apply_group(settings, "training", &self.training)?;
        apply_group(
            &mut settings["training"],
            "auxiliaryTargets",
            &self.auxiliary,
        )
    }
}
