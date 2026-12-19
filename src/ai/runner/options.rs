use super::{encoding::EncoderArgs, lineup::UNIFORM, schedule::Pool};
use crate::{
    ai::{grid::GridSpec, selfplay::Exploration},
    Result,
};

pub const HELP: &str =
    "boards-ai selfplay --output PATH [--model ID|PATH] [--cheap-probability P] [--cheap-visits N]
    [--encoder ID] [--encoder-options JSON | --past-occu N]
    [--root-noise-weight W] [--root-noise-concentration A] [--forced-playouts C]
    [--root-temperature-early T] [--root-temperature T] [--move-temperature-early T] [--move-temperature T]
boards-ai match --against ID|PATH [--model ID|PATH] [--opening N] [--ms N]
boards-ai replay [--input games.jsonl] [--features | --extract INDEX saved.json] [--audit FILE]
    [--learner run.json | [--encoder ID] [--encoder-options JSON | --past-occu N]]
boards-ai describe [--config FILE] [--encoder ID] [--encoder-options JSON | --past-occu N] [--grid JSON]
boards-ai preflight train|match --config FILE --grid JSON --seed N --games N [--start-index N]
boards-ai grid FILE.cleg [--embed-scale N] [--samples N]
boards-ai bind teacher|opponent --config FILE [--model ID|PATH]
boards-ai inspect MODEL.onnx
Common options: --games 16 --workers 2 --visits 64 --seed 1 --max-events 10000
Use --start-index N or --indices 0,2,4 for task scheduling. Use --branch N with saved records.
Use --config FILE for a Boards game configuration or record, or --sizes 6,8,6x8 for Othello.
For Go, --past-occu N adds N previous boards to the learner's input. Omit for current occupancy alone on a fresh run.
Self-play and bind teacher default to uniform MCTS. Use --model default for the game's evaluator.
Choose a registered evaluator ID, a PyTorch .pt or ONNX .onnx path, or ID=PATH. Matches also accept random and game-specific samplers as players. Matches alternate colors in pairs with identical random openings.
Use --python PATH --device cpu|cuda --games-per-worker N --batch-size N --wait-us N --cache-mib N --batch-mib N.
Use --inference-timeout-ms N for a deadline per model load or batch (default off).
Use --ms for an equal wall-time budget per move instead of --visits.";

#[derive(PartialEq)]
pub enum Mode {
    Selfplay,
    Match,
    Describe,
    Preflight { paired: bool },
    Bind { teacher: bool },
}

pub struct Options {
    pub games: usize,
    pub workers: usize,
    pub pool: Pool,
    pub run: String,
    pub split: String,
    pub branch: Option<usize>,
    indices: Vec<usize>,
    start: usize,
    pub max_events: usize,
    pub visits: u32,
    pub cheap_visits: u32,
    pub cheap_probability: f64,
    pub exploration: Exploration,
    pub seed: u64,
    pub model: String,
    pub against: Option<String>,
    pub output: Option<String>,
    pub opening: usize,
    pub ms: Option<u64>,
    pub encoder: EncoderArgs,
    pub grid: Option<GridSpec>,
    pub python: String,
    pub device: String,
    pub slots: usize,
    pub batch_size: usize,
    pub wait_us: u64,
    pub cache_mib: usize,
    pub batch_mib: usize,
    pub inference_timeout_ms: Option<std::num::NonZeroU64>,
}

fn number<T: std::str::FromStr>(s: &str) -> Result<T> {
    s.parse().map_err(|_| format!("Invalid number '{s}'."))
}

impl Options {
    pub fn index(&self, offset: usize) -> usize {
        self.indices
            .get(offset)
            .copied()
            .unwrap_or(self.start + offset)
    }

    pub fn parse(mode: Mode, mut args: impl Iterator<Item = String>) -> Result<Self> {
        let training = mode == Mode::Selfplay;
        let paired = matches!(mode, Mode::Match | Mode::Preflight { paired: true });
        let uniform = matches!(mode, Mode::Selfplay | Mode::Bind { teacher: true });
        let mut o = Self {
            games: 16,
            workers: 2,
            pool: Pool::default(),
            run: "standalone".into(),
            split: if paired { "match" } else { "train" }.into(),
            branch: None,
            start: 0,
            indices: vec![],
            max_events: 10_000,
            visits: 64,
            cheap_visits: 0,
            cheap_probability: 0.,
            exploration: Exploration::default(),
            seed: 1,
            model: if uniform { UNIFORM } else { "default" }.into(),
            against: None,
            output: None,
            opening: if paired { 4 } else { 0 },
            ms: None,
            encoder: EncoderArgs::default(),
            grid: None,
            python: "python".into(),
            device: "cpu".into(),
            slots: 1,
            batch_size: 32,
            wait_us: 0,
            cache_mib: 64,
            batch_mib: 32,
            inference_timeout_ms: None,
        };
        let mut explicit_visits = false;
        let mut explicit_games = false;
        while let Some(key) = args.next() {
            let value = args
                .next()
                .ok_or_else(|| format!("Missing value for {key}."))?;
            if matches!(mode, Mode::Preflight { .. })
                && !matches!(
                    key.as_str(),
                    "--config"
                        | "--sizes"
                        | "--branch"
                        | "--grid"
                        | "--seed"
                        | "--split"
                        | "--games"
                        | "--start-index"
                        | "--run"
                        | "--max-events"
                )
            {
                return Err(format!("Unknown preflight option '{key}'."));
            }
            if mode == Mode::Describe
                && !matches!(
                    key.as_str(),
                    "--config"
                        | "--sizes"
                        | "--branch"
                        | "--encoder"
                        | "--encoder-options"
                        | "--past-occu"
                        | "--grid"
                )
            {
                return Err(format!(
                    "Unknown describe option '{key}'. Use inspect for a saved model."
                ));
            }
            match key.as_str() {
                "--games" => {
                    explicit_games = true;
                    o.games = number(&value)?;
                }
                "--indices" if training => {
                    o.indices = value.split(',').map(number).collect::<Result<_>>()?
                }
                "--start-index" => o.start = number(&value)?,
                "--run" => o.run = value,
                "--split" => o.split = value,
                "--branch" => o.branch = Some(number(&value)?),
                "--workers" => o.workers = number(&value)?,
                "--max-events" => o.max_events = number(&value)?,
                "--config" | "--sizes" if !o.pool.items.is_empty() => {
                    return Err("Choose one of --config or --sizes.".into());
                }
                "--config" => o.pool = Pool::read(&value)?,
                "--sizes" => {
                    for size in value.split(',') {
                        o.pool.push(crate::othello::recipe(size)?)?;
                    }
                }
                "--visits" => {
                    explicit_visits = true;
                    o.visits = number(&value)?;
                }
                "--seed" => o.seed = number(&value)?,
                "--model" => o.model = value,
                "--cheap-visits" if training => {
                    o.cheap_visits = number(&value)?;
                    if o.cheap_visits == 0 {
                        return Err("Cheap visits must be positive.".into());
                    }
                }
                "--cheap-probability" if training => o.cheap_probability = number(&value)?,
                "--root-noise-weight" if training => {
                    o.exploration.root_noise_weight = number(&value)?
                }
                "--root-noise-concentration" if training => {
                    o.exploration.root_noise_concentration = number(&value)?
                }
                "--forced-playouts" if training => o.exploration.forced_playouts = number(&value)?,
                "--root-temperature-early" if training => {
                    o.exploration.root_temperature_early = number(&value)?
                }
                "--root-temperature" if training => {
                    o.exploration.root_temperature = number(&value)?
                }
                "--move-temperature-early" if training => {
                    o.exploration.move_temperature_early = number(&value)?
                }
                "--move-temperature" if training => {
                    o.exploration.move_temperature = number(&value)?
                }
                "--encoder" | "--encoder-options" | "--past-occu"
                    if training || mode == Mode::Describe =>
                {
                    o.encoder.set(&key, value)?;
                }
                "--grid" if mode != Mode::Match => {
                    o.grid = Some(
                        serde_json::from_str(&value)
                            .map_err(|e| format!("Invalid CNN grid: {e}"))?,
                    )
                }
                "--python" => o.python = value,
                "--device" if matches!(value.as_str(), "cpu" | "cuda") => o.device = value,
                "--games-per-worker" => o.slots = number(&value)?,
                "--batch-size" => o.batch_size = number(&value)?,
                "--wait-us" => o.wait_us = number(&value)?,
                "--cache-mib" => o.cache_mib = number(&value)?,
                "--batch-mib" => o.batch_mib = number(&value)?,
                "--inference-timeout-ms" => o.inference_timeout_ms = Some(number(&value)?),
                "--output" => o.output = Some(value),
                "--against" if paired => o.against = Some(value),
                "--opening" => o.opening = number(&value)?,
                "--ms" if paired => o.ms = Some(number(&value)?),
                _ => return Err(format!("Unknown option {key}.")),
            }
        }
        if o.pool.items.is_empty() {
            o.pool.push(crate::othello::recipe("8")?)?;
        }
        if explicit_visits && o.ms.is_some() {
            return Err("Choose one of --visits or --ms.".into());
        }
        if !o.indices.is_empty() {
            if explicit_games || o.start > 0 || o.indices.windows(2).any(|w| w[0] >= w[1]) {
                return Err("Use sorted unique --indices without --games or --start-index.".into());
            }
            o.games = o.indices.len();
        }
        if o.run.is_empty() || o.split.is_empty() {
            return Err("Run and split identifiers cannot be empty.".into());
        }
        if o.start.checked_add(o.games).is_none() {
            return Err("Task index overflow.".into());
        }
        if paired && (!o.games.is_multiple_of(2) || !o.start.is_multiple_of(2)) {
            return Err("Specify an even number of games for paired matches.".into());
        }
        if o.max_events == 0 {
            return Err("The event limit must be positive.".into());
        }
        if o.games == 0 || o.workers == 0 || o.visits == 0 || o.ms == Some(0) {
            return Err("Games, workers and search budgets must be positive.".into());
        }
        if o.cheap_visits == 0 {
            o.cheap_visits = (o.visits / 6).max(1);
        }
        if o.cheap_visits > o.visits || !(0.0..=1.0).contains(&o.cheap_probability) {
            return Err("Invalid cheap search visits or probability.".into());
        }
        o.exploration.validate()?;
        if training && o.output.is_none() {
            return Err("Specify --output for self-play.".into());
        }
        if mode == Mode::Match && o.against.is_none() {
            return Err("Specify --against for a match.".into());
        }
        // A synchronous search must never run down a waiting game's clock.
        if o.ms.is_some() {
            o.slots = o.slots.min(1);
        }
        o.workers = o.workers.min(o.games);
        o.slots = o.slots.min(o.games.div_ceil(o.workers));
        if o.slots.checked_mul(o.workers).is_none()
            || o.batch_size == 0
            || o.slots == 0
            || o.batch_mib == 0
            || o.batch_mib > usize::MAX >> 20
            || o.cache_mib > usize::MAX >> 20
        {
            return Err("Invalid queue capacity, batch size or memory budget.".into());
        }
        Ok(o)
    }
}
