//! Self-play and paired evaluation. Each worker owns its rules,
//! sampler and trees. Neural services queue one observation per request.
mod branch;
mod budget;
mod cli;
mod decision;
mod driver;
mod encoding;
mod evaluate;
pub(crate) mod external;
mod game_record;
mod grid;
mod learner;
mod lineup;
mod options;
mod plan;
mod play;
mod record;
mod regenerate;
mod replay;
mod replay_cli;
mod report;
mod runtime;
mod schedule;
mod service;
mod sources;
mod streams;
#[cfg(test)]
mod tests;
mod training;
mod verify;
mod weighting;
mod worker;

use super::{Contract, Evaluate, GameConfigMatcher, ModelSpec, Registry};
use crate::{game_model::MatcherInput, GameOperation, Result};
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
    matcher: MatcherInput,
    utility: &super::utility::Options,
) -> Result<ModelSpec> {
    let sources = pool.selfplay_sources();
    let source = sources.first().ok_or("No model sources.")?;
    let game_config_matcher = matcher.parse(source.game()?)?;
    let contract = describe(sources, encoder, grid, Some(&game_config_matcher))?;
    let model = ModelSpec::configured(contract, game_config_matcher, utility)?;
    check_evaluation_sources(pool, &model)?;
    Ok(model)
}

fn check_evaluation_sources(pool: &schedule::Pool, model: &ModelSpec) -> Result<()> {
    if let Some(sources) = pool.separate_evaluation_sources() {
        check_sources(sources, model).map_err(|e| format!("Evaluation: {e}"))?;
    }
    Ok(())
}

/// Standalone players and evaluation opponents can have narrower matchers
/// than the learner. Apply the same declaration check before any draws.
fn check_sources(sources: &[sources::Source], model: &ModelSpec) -> Result<()> {
    let contract = &model.contract;
    let encoder =
        encoding::EncoderArgs::new(contract.encoder.clone(), contract.encoder_options.clone());
    let observed = describe(
        sources,
        &encoder,
        contract.grid.as_ref(),
        Some(&model.game_config_matcher),
    )?;
    if observed != *contract {
        return Err("Source encoding disagrees with the model contract.".into());
    }
    Ok(())
}

fn describe(
    sources: &[sources::Source],
    encoder: &encoding::EncoderArgs,
    grid: Option<&super::grid::GridSpec>,
    matcher: Option<&GameConfigMatcher>,
) -> Result<Contract> {
    if let Some(grid) = grid {
        grid.shape()?;
    }
    let options = encoder.options(None);
    let mut contract: Option<Contract> = None;
    for (source, input) in sources.iter().enumerate() {
        let request = crate::ai::ModelRequest {
            encoder: encoder.id.as_deref(),
            matcher,
            options: contract
                .as_ref()
                .map_or(&options, |model| &model.encoder_options),
            grid,
        };
        let next = input
            .describe(request)
            .map_err(|e| format!("Source {source}: {e}"))?;
        if let Some(current) = &contract {
            if current != &next {
                return Err("Sources need a common neural contract.".into());
            }
        } else {
            contract = Some(next);
        }
    }
    contract.ok_or_else(|| "No model sources.".into())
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
