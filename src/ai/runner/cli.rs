//! One command tree owns parsing, argument relationships and help. The
//! training loop constructs Options directly without going through clap.
mod play;

use super::{describe, evaluate, generate, grid, replay_cli, schedule::Pool, training};
use crate::Result;
use clap::{error::ErrorKind, Parser};
use serde_json::{json, Map, Value};
use std::path::PathBuf;

pub(super) use play::{ExplorationArgs, UtilityArgs};

pub(super) fn parse_json<T: serde::de::DeserializeOwned>(text: &str) -> serde_json::Result<T> {
    serde_json::from_str(text)
}

/// Override groups omit absent flags and use the run configuration's field names.
pub(super) fn fields(group: &impl serde::Serialize) -> Map<String, Value> {
    let Value::Object(fields) = json!(group) else {
        unreachable!("CLI setting groups are structs")
    };
    fields
}

/// Only the command line interprets a file as a single game, a source list
/// or a saved training run. The scheduler receives resolved declarations.
pub(super) fn read_pool(path: &str, paired: bool) -> Result<Pool> {
    let bytes = std::fs::read(path).map_err(|e| format!("Cannot read {path}: {e}"))?;
    let value: Value = serde_json::from_slice(&bytes).map_err(|e| e.to_string())?;
    // A saved run nests its sources under settings. A recipe pool has them at the root.
    if value.get("settings").is_some() {
        let run: training::Run = serde_json::from_value(value)
            .map_err(|e| format!("Invalid training run {path}: {e}"))?;
        return run.pool(paired).map_err(|e| e.to_string());
    }
    let mut pool = Pool::default();
    pool.load(value)?;
    Ok(pool)
}

/// Generate, verify and train on Boards games.
#[derive(Parser)]
#[command(bin_name = "boards-ai", no_binary_name = true)]
pub(super) enum Command {
    /// Train from self-play or saved games, or continue an existing run.
    Train(training::Args),
    /// List committed game and match counts and check for missing or empty files.
    Archive { run: PathBuf },
    /// Score a JSONL file of paired matches.
    Evaluate { matches: PathBuf },
    /// Generate training games using MCTS.
    Selfplay(play::Selfplay),
    /// Play paired games with reversed seats and identical openings.
    Match(play::Match),
    /// Verify JSONL trajectories, inspect training features or extract a game.
    Replay(replay_cli::Args),
    /// Describe the neural inputs and outputs for the selected sources.
    Describe {
        #[command(flatten)]
        sources: play::Sources,
        #[command(flatten)]
        inputs: play::Inputs,
        /// Validate all sources against this game-specific matcher and include it in the spec.
        #[arg(long, value_name = "JSON", value_parser = parse_json::<Value>)]
        game_config_matcher: Option<Value>,
    },
    /// Measure the grid needed for a particular Cleg board.
    Grid(grid::Args),
}

pub fn run(args: impl Iterator<Item = String>) -> Result<()> {
    let command = match Command::try_parse_from(args) {
        Ok(command) => command,
        Err(e)
            if matches!(
                e.kind(),
                ErrorKind::DisplayHelp | ErrorKind::DisplayHelpOnMissingArgumentOrSubcommand
            ) =>
        {
            print!("{e}");
            return Ok(());
        }
        Err(e) => return Err(e.to_string()),
    };
    match command {
        Command::Train(args) => training::train(args).map_err(|e| e.to_string())?,
        Command::Archive { run } => training::audit(run).map_err(|e| e.to_string())?,
        Command::Evaluate { matches } => println!("{}", json!(evaluate::report(&matches)?)),
        Command::Selfplay(args) => println!("{}", generate(args.options()?)?),
        Command::Match(args) => println!("{}", generate(args.options()?)?),
        Command::Replay(args) => replay_cli::run(args)?,
        Command::Describe {
            sources,
            inputs,
            game_config_matcher,
        } => {
            let pool = sources.pool(false)?;
            let grid = inputs.grid.as_ref();
            let (spec, sources) = if let Some(raw) = game_config_matcher {
                let (model, sources) = super::describe_model(&pool, &inputs.encoder, grid, raw)?;
                (json!(model), sources)
            } else {
                let (contract, sources) = describe(&pool, &inputs.encoder, grid, None)?;
                (json!(contract), sources)
            };
            println!("{}", json!({"spec":spec,"sources":sources}));
        }
        Command::Grid(args) => grid::run(args)?,
    }
    Ok(())
}
