use crate::{graph::Grid, Result};
use serde_json::{json, Value};

pub const HELP: &str =
    "boards-ai selfplay --output PATH [--model heuristic|bundled|PATH] [--cheap-probability P] [--cheap-visits N]
boards-ai match --against heuristic|random|bundled|PATH [--model heuristic|bundled|PATH] [--opening N] [--ms N]
boards-ai predict --model PATH < features.json
Common options: --games 16 --workers 2 --visits 64 --seed 1 --max-events 10000
Use --config FILE for a Boards game configuration or record, or --sizes 6,8,6x8 for Othello.
The default engine is heuristic. Matches alternate colors in pairs with identical random openings.
Use --inference inline|batch (default inline).
Use --ms for an equal wall-time budget per move instead of --visits.";

pub struct Options {
    pub games: usize,
    pub workers: usize,
    pub configurations: Vec<Value>,
    pub max_events: usize,
    pub visits: u32,
    pub cheap_visits: u32,
    pub cheap_probability: f64,
    pub seed: u64,
    pub model: String,
    pub against: Option<String>,
    pub output: Option<String>,
    pub opening: usize,
    pub ms: Option<u64>,
    pub batch: bool,
}

fn number<T: std::str::FromStr>(s: &str) -> Result<T> {
    s.parse().map_err(|_| format!("Invalid number '{s}'."))
}

fn dimensions(s: &str) -> Result<Grid> {
    let (w, h) = s.split_once('x').unwrap_or((s, s));
    let grid = Grid {
        width: number(w)?,
        height: number(h)?,
    }
    .check(2)?;
    grid.width
        .checked_mul(grid.height)
        .ok_or("Grid size overflow.")?;
    Ok(grid)
}

pub fn default_config() -> Value {
    json!({"game":"othello","dimensions":Grid::square(8)})
}

impl Options {
    pub fn parse(training: bool, mut args: impl Iterator<Item = String>) -> Result<Self> {
        let mut o = Self {
            games: 16,
            workers: 2,
            configurations: vec![],
            max_events: 10_000,
            visits: 64,
            cheap_visits: 0,
            cheap_probability: 0.,
            seed: 1,
            model: "heuristic".into(),
            against: None,
            output: None,
            opening: 4,
            ms: None,
            batch: false,
        };
        let mut explicit_visits = false;
        while let Some(key) = args.next() {
            let value = args
                .next()
                .ok_or_else(|| format!("Missing value for {key}."))?;
            match key.as_str() {
                "--games" => o.games = number(&value)?,
                "--workers" => o.workers = number(&value)?,
                "--max-events" => o.max_events = number(&value)?,
                "--config" | "--sizes" if !o.configurations.is_empty() => {
                    return Err("Choose one of --config or --sizes.".into());
                }
                "--config" => {
                    let data =
                        std::fs::read(&value).map_err(|e| format!("Cannot read {value}: {e}"))?;
                    let mut game: Value =
                        serde_json::from_slice(&data).map_err(|e| e.to_string())?;
                    if let Some(config) = game.get_mut("config") {
                        game = config.take();
                    }
                    o.configurations.push(game);
                }
                "--sizes" => {
                    for size in value.split(',') {
                        o.configurations
                            .push(json!({"game":"othello","dimensions":dimensions(size)?}));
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
                "--inference" => {
                    o.batch = match value.as_str() {
                        "inline" => false,
                        "batch" => true,
                        _ => return Err("Use --inference inline or --inference batch.".into()),
                    }
                }
                "--output" => o.output = Some(value),
                "--against" if !training => o.against = Some(value),
                "--opening" if !training => o.opening = number(&value)?,
                "--ms" if !training => o.ms = Some(number(&value)?),
                _ => return Err(format!("Unknown option {key}.")),
            }
        }
        if o.configurations.is_empty() {
            o.configurations.push(default_config());
        }
        if explicit_visits && o.ms.is_some() {
            return Err("Choose one of --visits or --ms.".into());
        }
        if !training && !o.games.is_multiple_of(2) {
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
        if training && o.output.is_none() {
            return Err("Specify --output for self-play.".into());
        }
        if !training && o.against.is_none() {
            return Err("Specify --against for a match.".into());
        }
        if o.model == "random" {
            return Err("Use random as --against only.".into());
        }
        o.workers = o.workers.min(o.games);
        Ok(o)
    }
}
