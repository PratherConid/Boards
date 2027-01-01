//! Standalone play and match commands share the scheduler and execution
//! settings. Only self-play accepts learner inputs and root noise settings.
use super::super::{
    encoding::EncoderArgs,
    external::Program,
    lineup::{PlayerSearch, UNIFORM},
    options::Tasks,
    plan::{Limit, Sampling, SearchPlan, SelfPlay},
    runtime::Runtime,
    service::PlayerSpec,
    sources::{Declaration, SourceGenerator},
    Options,
};
use crate::{
    ai::{grid::GridSpec, selfplay::Exploration, Puct, PuctMode},
    Result,
};
use clap::Args;
use std::path::PathBuf;

#[derive(Args)]
#[command(mut_arg("ply_bound_by_num_node", |a| a.requires("config")))]
pub struct Sources {
    /// Game configuration generator, source generator, saved game or training run.json.
    #[arg(long, value_name = "FILE", conflicts_with = "sizes")]
    config: Option<String>,
    /// Sample uniformly from comma-separated Othello sizes, e.g. 6,8,6x8.
    #[arg(long, value_delimiter = ',', default_value = "8", action = clap::ArgAction::Set)]
    sizes: Vec<String>,
    #[command(flatten)]
    generation: super::GeneratorArgs,
}

impl Sources {
    pub(super) fn resolve(self) -> Result<super::SelectedSources> {
        if let Some(path) = self.config {
            return self.generation.read_sources(&path);
        }
        let sources = self
            .sizes
            .iter()
            .map(|size| crate::othello::size_generator(size).map(Declaration::single))
            .collect::<Result<Vec<_>>>()?;
        super::SelectedSources::standalone(&SourceGenerator::equally_likely(sources)?)
    }
}

#[derive(Args, Default)]
#[command(next_help_heading = "Learner inputs")]
pub struct Inputs {
    #[command(flatten)]
    pub encoder: EncoderArgs,
    /// CNN grid specification.
    #[arg(long, value_name = "JSON", value_parser = super::parse_json::<GridSpec>)]
    pub grid: Option<GridSpec>,
}

#[derive(Args, serde::Serialize)]
#[serde(rename_all = "camelCase")]
#[command(next_help_heading = "PUCT search")]
pub struct PuctArgs {
    /// Compare same-seat paths together or one action at a time.
    #[arg(long = "puct-mode", value_enum)]
    #[serde(skip_serializing_if = "Option::is_none")]
    mode: Option<PuctMode>,
    /// Initial exploration coefficient (1 for play, 1.1 for self-play).
    #[arg(long = "c-puct", value_name = "X")]
    #[serde(skip_serializing_if = "Option::is_none")]
    coefficient: Option<f64>,
    /// Coefficient of ln(1 + child visits / base). Zero disables growth.
    #[arg(long = "puct-log-growth-coeff", value_name = "X")]
    #[serde(skip_serializing_if = "Option::is_none")]
    log_growth_coeff: Option<f64>,
    /// Positive visit scale for logarithmic exploration growth (500).
    #[arg(long = "puct-log-growth-base", value_name = "X")]
    #[serde(skip_serializing_if = "Option::is_none")]
    log_growth_base: Option<f64>,
    /// First-play urgency reduction below the root and at cheap roots (0.2).
    #[arg(long, value_name = "X")]
    #[serde(skip_serializing_if = "Option::is_none")]
    fpu_reduction: Option<f64>,
    /// Root reduction for play (0.1) or full self-play searches (0).
    #[arg(long, value_name = "X")]
    #[serde(skip_serializing_if = "Option::is_none")]
    root_fpu_reduction: Option<f64>,
    /// Exponent on visited prior mass when blending the parent search mean (2).
    #[arg(long, value_name = "X")]
    #[serde(skip_serializing_if = "Option::is_none")]
    fpu_parent_weight_pow: Option<f64>,
}

fn with_overrides<T: serde::Serialize + serde::de::DeserializeOwned>(
    defaults: T,
    flags: &Option<impl serde::Serialize>,
) -> Result<T> {
    let Some(flags) = flags else {
        return Ok(defaults);
    };
    let mut settings = super::fields(&defaults);
    settings.extend(super::fields(flags));
    serde_json::from_value(settings.into()).map_err(|e| e.to_string())
}

#[derive(Args, serde::Serialize)]
#[serde(rename_all = "camelCase")]
#[command(next_help_heading = "Self-play exploration")]
pub struct ExplorationArgs {
    /// Portion of the root prior replaced by noise. Zero disables noise.
    #[arg(long, value_name = "X")]
    #[serde(skip_serializing_if = "Option::is_none")]
    root_noise_weight: Option<f64>,
    /// Total Dirichlet concentration over legal root actions.
    #[arg(long, value_name = "X")]
    #[serde(skip_serializing_if = "Option::is_none")]
    root_noise_concentration: Option<f64>,
    /// Forced visit coefficient. Zero disables forcing.
    #[arg(long, value_name = "X")]
    #[serde(skip_serializing_if = "Option::is_none")]
    forced_playouts: Option<f64>,
    /// Opening policy temperature before root noise.
    #[arg(long, value_name = "X")]
    #[serde(skip_serializing_if = "Option::is_none")]
    root_temperature_early: Option<f64>,
    /// Late-game policy temperature before root noise.
    #[arg(long, value_name = "X")]
    #[serde(skip_serializing_if = "Option::is_none")]
    root_temperature: Option<f64>,
    /// Opening move sampling temperature.
    #[arg(long, value_name = "X")]
    #[serde(skip_serializing_if = "Option::is_none")]
    move_temperature_early: Option<f64>,
    /// Late-game move sampling temperature.
    #[arg(long, value_name = "X")]
    #[serde(skip_serializing_if = "Option::is_none")]
    move_temperature: Option<f64>,
}

#[derive(Args, serde::Serialize)]
#[serde(rename_all = "camelCase")]
#[command(next_help_heading = "Search utility (Go and Quantum Go)")]
pub struct SearchUtilityArgs {
    /// Fraction of the score term centered on the root margin (0 to 1, default 0).
    #[arg(long, value_name = "X")]
    #[serde(skip_serializing_if = "Option::is_none")]
    dynamic_score_fraction: Option<f64>,
    /// Proportion of the root lead to move towards zero (0 to 1, default 0.2).
    #[arg(long, value_name = "X")]
    #[serde(skip_serializing_if = "Option::is_none")]
    dynamic_center_zero_weight: Option<f64>,
    /// Positive scale in units of sqrt(board vertices), default 0.75.
    #[arg(long, value_name = "X")]
    #[serde(skip_serializing_if = "Option::is_none")]
    dynamic_center_scale: Option<f64>,
}

#[derive(Args, serde::Serialize)]
#[command(next_help_heading = "Game utility")]
#[serde(rename_all = "camelCase")]
pub struct UtilityArgs {
    /// Go and Quantum Go only. Rank earlier resignations below later ones.
    #[arg(long, num_args = 0..=1, default_missing_value = "true", require_equals = true)]
    #[serde(skip_serializing_if = "Option::is_none")]
    punish_early_resign: Option<bool>,
    /// Go and Quantum Go. Multiply the score term's default weight of 1/(players-1).
    #[arg(long, value_name = "X")]
    #[serde(skip_serializing_if = "Option::is_none")]
    score_utility_multiplier: Option<f64>,
}

#[derive(Args)]
struct Games {
    #[command(flatten)]
    sources: Sources,
    /// Number of games. Matches require complete pairs.
    #[arg(long, default_value_t = 16)]
    games: usize,
    /// Index of the first task.
    #[arg(long, default_value_t = 0)]
    start_index: usize,
    /// Run identifier recorded with each game.
    #[arg(long, default_value = "standalone")]
    run: String,
    /// Saved game node from which to start.
    #[arg(long)]
    branch: Option<usize>,
    /// Fail if a game still has no result after this many rule events.
    #[arg(long, default_value_t = 10_000)]
    max_events: usize,
    /// Run seed for reproducible setup and search streams.
    #[arg(long, default_value_t = 1)]
    seed: u64,
    /// Full visit budget per MCTS action or external engine move.
    #[arg(long, default_value_t = 64)]
    visits: u32,
    /// Name of the recorded data split.
    #[arg(long, default_value = "train")]
    split: String,
    #[command(flatten)]
    runtime: Runtime,
    #[command(flatten)]
    utility: UtilityArgs,
}

impl Games {
    fn options(
        self,
        plan: SearchPlan,
        output: Option<PathBuf>,
        model: PlayerSpec,
        against: Option<PlayerSpec>,
        learner: Option<Learner>,
    ) -> Result<Options> {
        let Learner {
            inputs,
            record_scores,
            indices,
        } = learner.unwrap_or_default();
        let tasks = match indices {
            Some(selected) => Tasks::Selected(selected),
            None => Tasks::Range(
                self.start_index
                    ..self
                        .start_index
                        .checked_add(self.games)
                        .ok_or("Task index overflow.")?,
            ),
        };
        Ok(Options {
            runtime: self.runtime,
            pool: self.sources.resolve()?.pool,
            run: self.run,
            split: self.split,
            branch: self.branch,
            tasks,
            max_events: self.max_events,
            plan,
            utility: super::fields(&self.utility),
            seed: self.seed,
            model,
            against,
            output: output.map(super::super::options::Output::New),
            record_scores,
            encoder: inputs.encoder,
            grid: inputs.grid,
        })
    }
}

#[derive(Args, Default)]
struct Learner {
    /// Include available search scores for later temporal score training.
    #[arg(long, default_value_t = true, action = clap::ArgAction::Set)]
    record_scores: bool,
    /// Sorted, unique task indices, e.g. 0,2,4.
    #[arg(long, value_delimiter = ',', conflicts_with_all = ["games", "start_index"], action = clap::ArgAction::Set)]
    indices: Option<Vec<usize>>,
    #[command(flatten)]
    inputs: Inputs,
}

#[derive(Args)]
#[command(mut_arg("visits", |a| a.default_value("600")))]
pub struct Selfplay {
    /// New JSONL file for completed games.
    #[arg(long, value_name = "FILE")]
    output: PathBuf,
    /// Evaluator name, .pt or .onnx file, or ID=PATH.
    #[arg(long, default_value = UNIFORM)]
    model: String,
    /// Random opening plies before search.
    #[arg(long, default_value_t = 0)]
    opening: usize,
    /// Visits for a cheap search. Defaults to 100, capped at the full budget.
    #[arg(long)]
    cheap_visits: Option<u32>,
    /// Probability of choosing the cheap visit budget.
    #[arg(long, default_value_t = SelfPlay::DEFAULT_CHEAP_PROBABILITY)]
    cheap_probability: f64,
    #[command(flatten)]
    common: Games,
    #[command(flatten)]
    learner: Learner,
    #[command(flatten)]
    puct: Option<PuctArgs>,
    #[command(flatten)]
    search_utility: SearchUtilityArgs,
    #[command(flatten)]
    exploration: Option<ExplorationArgs>,
    #[command(flatten)]
    sampling: Option<super::SamplingArgs>,
}

impl Selfplay {
    pub fn options(self) -> Result<Options> {
        let visits = self.common.visits;
        let cheap_visits = self
            .cheap_visits
            .unwrap_or_else(|| SelfPlay::default_cheap_visits(visits));
        let plan = SearchPlan::SelfPlay(SelfPlay {
            visits,
            cheap_visits,
            sampling: with_overrides(Sampling::new(cheap_visits), &self.sampling)?,
            cheap_probability: self.cheap_probability,
            opening: self.opening,
            exploration: with_overrides(Exploration::default(), &self.exploration)?,
        });
        let search = PlayerSearch {
            puct: with_overrides(Puct::SELF_PLAY, &self.puct)?,
            utility: super::fields(&self.search_utility),
        };
        self.common.options(
            plan,
            Some(self.output),
            PlayerSpec::parse(&self.model, search),
            None,
            Some(self.learner),
        )
    }
}

// Serde can also deserialize a struct from a positional array. Player options
// must be named so a field reorder cannot change a command's meaning.
fn match_search(text: &str) -> Result<PlayerSearch> {
    let fields = super::parse_json::<serde_json::Map<String, serde_json::Value>>(text)
        .map_err(|e| e.to_string())?;
    if fields.values().any(|value| !value.is_object()) {
        return Err("Expected named PUCT and search utility settings.".into());
    }
    serde_json::from_value(fields.into()).map_err(|e| e.to_string())
}

#[derive(Args)]
#[command(mut_arg("split", |a| a.default_value("match")))]
pub struct Match {
    /// First evaluator, model or registered move sampler.
    #[arg(long, default_value = "default")]
    model: String,
    /// MCTS settings for --model, e.g. {"puct":{"mode":"flat"},"utility":{"dynamicScoreFraction":0.75}}.
    #[arg(long, value_name = "JSON", value_parser = match_search)]
    model_search: Option<PlayerSearch>,
    /// Opposing evaluator, model or registered move sampler.
    #[arg(
        long,
        required_unless_present = "against_katago",
        conflicts_with = "against_katago"
    )]
    against: Option<String>,
    /// Independent MCTS settings for --against, e.g. {"puct":{"mode":"sequential"}}.
    #[arg(long, value_name = "JSON", conflicts_with = "against_katago", value_parser = match_search)]
    against_search: Option<PlayerSearch>,
    /// Play against this KataGo network using parallel JSON analysis.
    #[arg(long, value_name = "MODEL", requires = "config")]
    against_katago: Option<PathBuf>,
    /// KataGo executable. Defaults to katago on PATH.
    #[arg(long, value_name = "FILE", requires = "against_katago")]
    katago_bin: Option<PathBuf>,
    /// Visible CUDA device for the KataGo process only.
    #[arg(long, value_name = "INDEX", requires = "against_katago")]
    katago_gpu: Option<usize>,
    /// New JSONL file for completed pairs.
    #[arg(long, value_name = "FILE")]
    output: Option<PathBuf>,
    /// Random opening plies shared by both games of a pair.
    #[arg(long, default_value_t = 4)]
    opening: usize,
    /// Milliseconds per MCTS action in place of a visit budget.
    #[arg(long, conflicts_with = "visits")]
    ms: Option<u64>,
    #[command(flatten)]
    common: Games,
}

impl Match {
    pub fn options(self) -> Result<Options> {
        let opponent = match (self.against, self.against_katago) {
            (Some(name), None) => PlayerSpec::parse(&name, self.against_search.unwrap_or_default()),
            (None, Some(model)) => {
                PlayerSpec::External(Program::KataGo(crate::go::katago::Launch {
                    executable: self.katago_bin.unwrap_or_else(|| "katago".into()),
                    model,
                    gpu: self.katago_gpu,
                }))
            }
            _ => return Err("Choose one match opponent.".into()),
        };
        let plan = SearchPlan::PairedMatch {
            opening: self.opening,
            budget: self
                .ms
                .map(Limit::TimeMs)
                .unwrap_or(Limit::Visits(self.common.visits)),
        };
        self.common.options(
            plan,
            self.output,
            PlayerSpec::parse(&self.model, self.model_search.unwrap_or_default()),
            Some(opponent),
            None,
        )
    }
}
