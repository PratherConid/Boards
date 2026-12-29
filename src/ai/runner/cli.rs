//! One command tree owns parsing, argument relationships and help. The
//! training loop constructs Options directly without going through clap.
mod play;
mod sampling;

use super::{
    describe, evaluate, generate, grid, replay_cli,
    schedule::Pool,
    sources::{Declaration, Input},
    training,
};
use crate::Result;
use clap::{error::ErrorKind, Parser};
use serde_json::{json, Map, Value};
use std::path::PathBuf;

pub(super) use play::{ExplorationArgs, PuctArgs, SearchUtilityArgs, UtilityArgs};
pub(super) use sampling::SamplingArgs;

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

#[derive(clap::Args, Default)]
pub(super) struct GeneratorArgs {
    /// Fresh Go games only. Multiply the node count by a uniform draw, round down and keep the tighter ply limit.
    #[arg(long, help_heading = "Game generation", num_args = 2, value_names = ["MIN", "MAX"], action = clap::ArgAction::Set)]
    ply_bound_by_num_node: Vec<f64>,
}

impl GeneratorArgs {
    pub fn apply(&self, entries: &mut [Declaration]) -> Result<()> {
        let [min, max] = self.ply_bound_by_num_node.as_slice() else {
            return Ok(());
        };
        for source in entries {
            let Input::GameConfigGenerator(g) = &mut source.input else {
                return Err("--ply-bound-by-num-node requires fresh Go games.".into());
            };
            crate::go::ConfigGenerator::set_ply_bound(g, *min, *max)?;
        }
        Ok(())
    }

    pub fn read_pool(&self, path: &str) -> Result<Pool> {
        self.parse_pool(super::sources::read_config(path.as_ref())?)
            .map_err(|e| format!("Invalid game sources in {path}: {e}"))
    }

    // The scheduler receives the same resolved declarations for a single
    // generator, a list of sources or the settings in a saved run.
    pub fn parse_pool(&self, mut value: Value) -> Result<Pool> {
        if value.get("settings").is_some() {
            let mut run: training::Run =
                serde_json::from_value(value).map_err(|e| format!("Invalid training run: {e}"))?;
            self.apply(&mut run.settings.sources)?;
            return run.settings.pool();
        }
        let mut entries = if let Some(sources) = value.get_mut("sources") {
            serde_json::from_value::<Vec<Declaration>>(sources.take()).map_err(|e| e.to_string())?
        } else {
            vec![Declaration::single(value)]
        };
        self.apply(&mut entries)?;
        Pool::new(&entries, None)
    }
}

/// Generate, verify and train on Boards games.
#[derive(Parser)]
#[command(bin_name = "boards-ai", no_binary_name = true)]
pub(super) enum Command {
    /// Train from self-play or saved games, or continue an existing run.
    Train(Box<training::Args>),
    /// List committed game and match counts and check for missing or empty files.
    Archive { run: PathBuf },
    /// Score a JSONL file of paired matches.
    Evaluate { matches: PathBuf },
    /// Generate training games using MCTS.
    Selfplay(Box<play::Selfplay>),
    /// Play paired games with reversed seats and identical openings.
    Match(Box<play::Match>),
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
        Command::Train(args) => training::train(*args).map_err(|e| e.to_string())?,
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
            let pool = sources.pool()?;
            let grid = inputs.grid.as_ref();
            let spec = if let Some(raw) = game_config_matcher {
                json!(super::describe_model(
                    &pool,
                    &inputs.encoder,
                    grid,
                    raw,
                    &Default::default()
                )?)
            } else {
                json!(describe(&pool, &inputs.encoder, grid, None)?)
            };
            println!("{}", json!({"spec":spec}));
        }
        Command::Grid(args) => grid::run(args)?,
    }
    Ok(())
}
