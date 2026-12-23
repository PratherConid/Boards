//! Self-play and paired evaluation. Each worker owns its rules,
//! sampler and trees. Neural services queue one observation per request.
mod branch;
mod cli;
mod decision;
mod driver;
mod encoding;
mod evaluate;
mod game_record;
mod grid;
mod learner;
mod lineup;
mod options;
mod plan;
mod play;
mod recipes;
mod record;
mod regenerate;
mod replay;
mod replay_cli;
mod report;
mod runtime;
mod schedule;
mod service;
mod streams;
#[cfg(test)]
mod tests;
mod training;
mod verify;
mod worker;

use super::{Contract, Evaluate, GameConfigMatcher, ModelSpec, Registry};
use crate::{GameOperation, Result};
pub use cli::run;
use options::Options;
use serde_json::Value;
use service::Service;
use std::{fs::File, io::BufWriter, path::Path};

impl GameOperation for crate::ai::ModelRequest<'_> {
    type Output = Contract;

    fn apply<G: Evaluate>(self, game: G) -> Result<Contract> {
        let registry = Registry::new(&game)?;
        let encoder = registry
            .training_encoder(self.encoder)?
            .ok_or("No encoder for this game.")?;
        encoder.describe(self, Some(game.info().board.len()))
    }
}

fn describe_model(
    pool: &schedule::Pool,
    encoder: &encoding::EncoderArgs,
    grid: Option<&super::grid::GridSpec>,
    raw: Value,
) -> Result<(ModelSpec, Vec<recipes::Description>)> {
    let source = pool.items.first().ok_or("No model sources.")?;
    let game_config_matcher = GameConfigMatcher::read(source.game()?, raw)?;
    let (contract, sources) = describe(pool, encoder, grid, Some(&game_config_matcher))?;
    Ok((
        ModelSpec {
            contract,
            game_config_matcher,
        },
        sources,
    ))
}

/// Standalone players and evaluation opponents can have narrower matchers
/// than the learner. Apply the same declaration check before any draws.
fn check_generators(pool: &schedule::Pool, model: &ModelSpec) -> Result<()> {
    let contract = &model.contract;
    for (index, source) in pool.items.iter().enumerate() {
        if let Some(generator) = &source.config_generator {
            let request = crate::ai::ModelRequest {
                encoder: Some(&contract.encoder),
                matcher: Some(&model.game_config_matcher),
                generator: Some(generator),
                options: &contract.encoder_options,
                grid: contract.grid.as_ref(),
            };
            source
                .describe(request)
                .map_err(|e| format!("Source {index}: {e}"))?;
        }
    }
    Ok(())
}

fn describe(
    pool: &schedule::Pool,
    encoder: &encoding::EncoderArgs,
    grid: Option<&super::grid::GridSpec>,
    matcher: Option<&GameConfigMatcher>,
) -> Result<(Contract, Vec<recipes::Description>)> {
    if let Some(grid) = grid {
        grid.shape()?;
    }
    let options = encoder.options(None);
    let mut contract: Option<Contract> = None;
    let mut sources = Vec::new();
    for (source, input) in pool.items.iter().enumerate() {
        let request = crate::ai::ModelRequest {
            encoder: encoder.id.as_deref(),
            matcher,
            generator: input.config_generator.as_ref(),
            options: contract
                .as_ref()
                .map_or(&options, |model| &model.encoder_options),
            grid,
        };
        let (next, entry) = input
            .describe(request)
            .map_err(|e| format!("Source {source}: {e}"))?;
        sources.push(entry);
        if let Some(current) = &contract {
            if current != &next {
                return Err("Sources need a common neural contract.".into());
            }
        } else {
            contract = Some(next);
        }
    }
    let contract = contract.ok_or("No model sources.")?;
    Ok((contract, sources))
}

fn project_root() -> &'static Path {
    Path::new(env!("CARGO_MANIFEST_DIR"))
}

fn read_json<T: serde::de::DeserializeOwned>(path: &Path) -> Result<T> {
    let data = std::fs::read(path).map_err(|e| format!("Cannot read {}: {e}", path.display()))?;
    serde_json::from_slice(&data).map_err(|e| format!("Invalid JSON in {}: {e}", path.display()))
}

fn output_directory(path: &Path) -> Result<std::path::PathBuf> {
    let project = project_root();
    let root = project.canonicalize().map_err(|e| e.to_string())?;
    let dir = path.canonicalize().map_err(|e| e.to_string())?;
    // Compare resolved paths, then use the project's spelling across the pipe.
    // Windows canonicalization adds a verbatim prefix that pathlib preserves.
    let relative = dir
        .strip_prefix(root)
        .map_err(|_| "Write training records inside the Boards repository.")?;
    Ok(project.join(relative))
}

fn create_records(path: &Path) -> Result<BufWriter<File>> {
    let path = std::path::absolute(path).map_err(|e| e.to_string())?;
    let parent = output_directory(path.parent().ok_or("Invalid recording path.")?)?;
    File::create_new(parent.join(path.file_name().ok_or("Invalid file name.")?))
        .map(BufWriter::new)
        .map_err(|e| format!("Cannot create {}: {e}", path.display()))
}

fn generate(options: Options) -> Result<Value> {
    driver::Driver::default().generate(options, None, |_, _| Ok(()))
}
