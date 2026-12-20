use super::{
    encoding::EncoderArgs,
    lineup::UNIFORM,
    plan::{Limit, SearchPlan, SelfPlay},
    runtime::Runtime,
    schedule::Pool,
    service::PlayerSpec,
};
use crate::{
    ai::{grid::GridSpec, selfplay::Exploration},
    Result,
};
use std::{ops::Range, path::PathBuf};

pub const HELP: &str =
    "boards-ai train --run DIR (--config FILE | --resume) [--iterations N] [--help]
boards-ai archive RUN_DIR
boards-ai evaluate MATCHES.jsonl
boards-ai selfplay --output PATH [--model ID|PATH] [--cheap-probability P] [--cheap-visits N]
    [--encoder ID] [--encoder-options JSON | [--past-occu N] [--n-bound N]]
    [--root-noise-weight W] [--root-noise-concentration A] [--forced-playouts C]
    [--root-temperature-early T] [--root-temperature T] [--move-temperature-early T] [--move-temperature T]
boards-ai match --against ID|PATH [--model ID|PATH] [--opening N] [--ms N]
boards-ai replay [--input games.jsonl] [--features | --extract INDEX saved.json] [--audit FILE]
    [--learner run.json | [--encoder ID] [--encoder-options JSON | [--past-occu N] [--n-bound N]]]
boards-ai describe [--config FILE] [--encoder ID] [--encoder-options JSON | [--past-occu N] [--n-bound N]] [--grid JSON]
boards-ai grid FILE.cleg [--seed N] [--embed-scale N]
Common options: --games 16 --workers 2 --visits 64 --seed 1 --max-events 10000
Use --start-index N or --indices 0,2,4 for task scheduling. Use --branch N with saved records.
Use --config FILE for a Boards game configuration or record, or --sizes 6,8,6x8 for Othello.
For Go, --past-occu N adds N previous boards to the learner's input. Omit for current occupancy alone on a fresh run.
Use --n-bound N to set the Go model's vertex bound for liberty channels and group sizes.
Self-play defaults to uniform MCTS. Use --model default for the game's evaluator.
Choose a registered evaluator ID, a PyTorch .pt or ONNX .onnx path, or ID=PATH. Matches also accept random and game-specific samplers as players. Matches alternate colors in pairs with identical random openings.
Use --python PATH --device cpu|cuda --games-per-worker N --batch-size N --wait-us N --cache-mib N --batch-mib N.
Use --inference-timeout-ms N for a deadline per model load or batch (default off).
Use --ms for an equal wall-time budget per move instead of --visits.";

#[derive(PartialEq)]
pub enum Mode {
    Selfplay,
    Match,
    Describe,
}

pub enum Tasks {
    Range(Range<usize>),
    Selected(Vec<usize>),
}

impl Tasks {
    pub fn len(&self) -> usize {
        match self {
            Self::Range(r) => r.len(),
            Self::Selected(indices) => indices.len(),
        }
    }

    pub fn index(&self, offset: usize) -> usize {
        match self {
            Self::Range(r) => r.start + offset,
            Self::Selected(indices) => indices[offset],
        }
    }
}

pub struct Options {
    pub runtime: Runtime,
    pub pool: Pool,
    pub run: String,
    pub split: String,
    pub branch: Option<usize>,
    pub tasks: Tasks,
    pub max_events: usize,
    pub plan: SearchPlan,
    pub seed: u64,
    pub model: PlayerSpec,
    pub against: Option<PlayerSpec>,
    pub output: Option<PathBuf>,
    pub encoder: EncoderArgs,
    pub grid: Option<GridSpec>,
}

pub(super) fn number<T: std::str::FromStr>(s: &str) -> Result<T> {
    s.parse().map_err(|_| format!("Invalid number '{s}'."))
}

pub(super) fn exploration_field(flag: &str) -> Option<&'static str> {
    Some(match flag {
        "--root-noise-weight" => "rootNoiseWeight",
        "--root-noise-concentration" => "rootNoiseConcentration",
        "--forced-playouts" => "forcedPlayouts",
        "--root-temperature-early" => "rootTemperatureEarly",
        "--root-temperature" => "rootTemperature",
        "--move-temperature-early" => "moveTemperatureEarly",
        "--move-temperature" => "moveTemperature",
        _ => return None,
    })
}

impl Options {
    pub fn prepare(&mut self) -> Result<()> {
        self.plan.validate()?;
        self.runtime.validate()?;
        let games = self.tasks.len();
        if games == 0 || self.max_events == 0 || self.run.is_empty() || self.split.is_empty() {
            return Err(
                "Expected games, a positive event limit, run and split identifiers.".into(),
            );
        }
        if self.plan.paired() != self.against.is_some() {
            return Err("Specify --against for a match.".into());
        }
        if self.plan.paired()
            && !matches!(&self.tasks, Tasks::Range(r) if r.start.is_multiple_of(2) && games.is_multiple_of(2))
        {
            return Err("Paired matches require complete pairs of tasks.".into());
        }
        if let Tasks::Selected(indices) = &self.tasks {
            if indices.windows(2).any(|w| w[0] >= w[1]) {
                return Err("Use sorted unique task indices.".into());
            }
        }
        if !self.plan.paired() && self.output.is_none() {
            return Err("Specify --output for self-play.".into());
        }
        let runtime = &mut self.runtime;
        // A synchronous search must never run down a waiting game's clock.
        if matches!(
            self.plan,
            SearchPlan::PairedMatch {
                budget: Limit::TimeMs(_),
                ..
            }
        ) {
            runtime.slots = 1;
        }
        runtime.workers = runtime.workers.min(games);
        runtime.slots = runtime.slots.min(games.div_ceil(runtime.workers));
        Ok(())
    }

    pub fn parse(mode: Mode, mut args: impl Iterator<Item = String>) -> Result<Self> {
        let training = mode == Mode::Selfplay;
        let paired = mode == Mode::Match;
        let mut runtime = Runtime::default();
        let mut pool = Pool::default();
        let mut run = "standalone".to_string();
        let mut split = if paired { "match" } else { "train" }.to_string();
        let mut model = if training { UNIFORM } else { "default" }.to_string();
        let (mut branch, mut against, mut output, mut grid) = (None, None, None, None);
        let (mut games, mut indices, mut start) = (None, None, None::<usize>);
        let (mut visits, mut cheap, mut ms) = (None, None, None);
        let mut opening = if paired { 4 } else { 0 };
        let mut cheap_probability = 0.;
        let mut exploration = serde_json::json!(Exploration::default());
        let mut encoder = EncoderArgs::default();
        let mut seed = 1;
        let mut max_events = 10_000;
        while let Some(key) = args.next() {
            let value = args
                .next()
                .ok_or_else(|| format!("Missing value for {key}."))?;
            match key.as_str() {
                "--config" | "--sizes" if !pool.items.is_empty() => {
                    return Err("Choose one of --config or --sizes.".into());
                }
                "--config" => pool = Pool::read(&value)?,
                "--sizes" => {
                    for size in value.split(',') {
                        pool.push(crate::othello::recipe(size)?)?;
                    }
                }
                "--encoder" | "--encoder-options" | "--past-occu" | "--n-bound" if !paired => {
                    encoder.set(&key, value)?;
                }
                "--grid" if !paired => {
                    grid = Some(
                        serde_json::from_str(&value)
                            .map_err(|e| format!("Invalid CNN grid: {e}"))?,
                    )
                }
                _ if mode == Mode::Describe => {
                    return Err(format!("Unknown describe option '{key}'."))
                }
                "--games" => games = Some(number(&value)?),
                "--indices" if training => {
                    indices = Some(value.split(',').map(number).collect::<Result<_>>()?)
                }
                "--start-index" => start = Some(number(&value)?),
                "--run" => run = value,
                "--split" => split = value,
                "--branch" => branch = Some(number(&value)?),
                "--max-events" => max_events = number(&value)?,
                "--visits" => visits = Some(number(&value)?),
                "--seed" => seed = number(&value)?,
                "--model" => model = value,
                "--cheap-visits" if training => cheap = Some(number(&value)?),
                "--cheap-probability" if training => cheap_probability = number(&value)?,
                "--output" => output = Some(value.into()),
                "--against" if paired => against = Some(value),
                "--opening" => opening = number(&value)?,
                "--ms" if paired => ms = Some(number(&value)?),
                _ => match exploration_field(&key) {
                    Some(field) if training => exploration[field] = number::<f64>(&value)?.into(),
                    _ => runtime.set(&key, value)?,
                },
            }
        }
        if pool.items.is_empty() {
            pool.push(crate::othello::recipe("8")?)?;
        }
        let tasks = if let Some(indices) = indices {
            if games.is_some() || start.is_some() {
                return Err("Use --indices without --games or --start-index.".into());
            }
            Tasks::Selected(indices)
        } else {
            let start = start.unwrap_or(0);
            Tasks::Range(
                start
                    ..start
                        .checked_add(games.unwrap_or(16))
                        .ok_or("Task index overflow.")?,
            )
        };
        if visits.is_some() && ms.is_some() {
            return Err("Choose one of --visits or --ms.".into());
        }
        let visits = visits.unwrap_or(64u32);
        let plan = if paired {
            SearchPlan::PairedMatch {
                opening,
                budget: ms.map(Limit::TimeMs).unwrap_or(Limit::Visits(visits)),
            }
        } else {
            SearchPlan::SelfPlay(SelfPlay {
                visits,
                cheap_visits: cheap.unwrap_or_else(|| (visits / 6).max(1)),
                cheap_probability,
                opening,
                exploration: serde_json::from_value(exploration).map_err(|e| e.to_string())?,
            })
        };
        Ok(Self {
            runtime,
            pool,
            run,
            split,
            branch,
            tasks,
            max_events,
            plan,
            seed,
            model: PlayerSpec::parse(&model),
            against: against.as_deref().map(PlayerSpec::parse),
            output,
            encoder,
            grid,
        })
    }
}
