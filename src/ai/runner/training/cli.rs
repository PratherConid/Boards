//! CLI options are applied before resolving a new run. On resume the saved
//! settings are authoritative, including when only individual flags are given.
use super::{
    runner::{
        encoding,
        options::{exploration_field, number},
        runtime::Runtime,
    },
    Result,
};
use serde_json::Value;
use std::path::{Path, PathBuf};

pub const HELP: &str = "boards-ai train --run DIR (--config FILE | --resume) [--iterations N]
    [--warm-start WEIGHTS.pt] [--retrain FILE.jsonl|dataset.json ...]
    [--python PATH] [--device cpu|cuda] [--workers N] [--games-per-worker N]
    [--batch-size N] [--wait-us N] [--cache-mib N] [--batch-mib N] [--inference-timeout-ms N]
    [--past-occu N] [--n-bound N] [--initial-games N] [--games-per-iteration N]
    [--full-visits N] [--cheap-visits N] [--cheap-probability P]
    [--root-noise-weight W] [--root-noise-concentration A] [--forced-playouts C]
    [--root-temperature-early T] [--root-temperature T] [--move-temperature-early T] [--move-temperature T]
    [--policy-target raw|pruned|lcb] [--value-targets terminal|blend|separate]
Iterations count total committed collections, including resumed work. Retraining uses one frozen dataset.
--batch-size limits inference batches. Set training.batch in the run file for optimizer batches.
Use --resume without --config to continue the saved settings.";

pub struct Args {
    pub run: PathBuf,
    pub config: Option<PathBuf>,
    pub resume: bool,
    pub warm_start: Option<PathBuf>,
    pub retrain: Vec<PathBuf>,
    pub iterations: usize,
    pub runtime: Runtime,
    overrides: Vec<(&'static str, &'static str, Value)>,
}

impl Args {
    pub fn parse(args: impl Iterator<Item = String>) -> Result<Self> {
        let mut args = args.peekable();
        let mut out = Self {
            run: PathBuf::new(),
            config: None,
            resume: false,
            warm_start: None,
            retrain: vec![],
            iterations: 1,
            overrides: vec![],
            runtime: Runtime {
                slots: 3,
                batch_size: 16,
                ..Runtime::default()
            },
        };
        while let Some(arg) = args.next() {
            if arg == "--resume" {
                out.resume = true;
                continue;
            }
            let (key, value) = match arg.split_once('=') {
                Some((key, value)) => (key, value.to_owned()),
                None => (
                    arg.as_str(),
                    args.next()
                        .filter(|s| !s.starts_with("--"))
                        .ok_or_else(|| format!("Missing value for {arg}."))?,
                ),
            };
            if value.is_empty() {
                return Err(format!("Missing value for {key}.").into());
            }
            let entry = match key {
                "--run" => {
                    out.run = value.into();
                    continue;
                }
                "--config" => {
                    out.config = Some(value.into());
                    continue;
                }
                "--iterations" => {
                    out.iterations = number(&value)?;
                    continue;
                }
                "--warm-start" => {
                    out.warm_start = Some(value.into());
                    continue;
                }
                "--retrain" => {
                    out.retrain.push(value.into());
                    while args.peek().is_some_and(|s| !s.starts_with("--")) {
                        out.retrain.push(args.next().unwrap().into());
                    }
                    continue;
                }
                "--past-occu" | "--n-bound" => {
                    let (name, option) = encoding::override_field(key, &value)?;
                    ("encoderOptions", name, option)
                }
                "--initial-games" => ("search", "initialGames", number::<u64>(&value)?.into()),
                "--games-per-iteration" => ("search", "games", number::<u64>(&value)?.into()),
                "--full-visits" => ("search", "visits", number::<u64>(&value)?.into()),
                "--cheap-visits" => ("search", "cheapVisits", number::<u64>(&value)?.into()),
                "--cheap-probability" => {
                    ("search", "cheapProbability", number::<f64>(&value)?.into())
                }
                "--policy-target" => ("training", "policyTarget", value.into()),
                "--value-targets" => ("training", "valueTargets", value.into()),
                _ => match exploration_field(key) {
                    Some(field) => ("exploration", field, number::<f64>(&value)?.into()),
                    None => {
                        out.runtime.set(key, value)?;
                        continue;
                    }
                },
            };
            out.overrides.push(entry);
        }
        if out.run == Path::new("") || out.iterations == 0 {
            return Err("Specify --run DIR and a positive iteration count.".into());
        }
        if out.resume && (!out.retrain.is_empty() || out.warm_start.is_some()) {
            return Err("Resume restores the committed data and optimizer.".into());
        }
        if !out.resume && out.config.is_none() {
            return Err("Specify --config for a new run.".into());
        }
        out.runtime.validate()?;
        out.check_offline(!out.retrain.is_empty())?;
        Ok(out)
    }

    pub fn check_offline(&self, offline: bool) -> Result<()> {
        if offline
            && (self.iterations != 1
                || self
                    .overrides
                    .iter()
                    .any(|(key, _, _)| matches!(*key, "search" | "exploration")))
        {
            return Err(
                "Retraining uses one frozen dataset and does not accept self-play settings.".into(),
            );
        }
        Ok(())
    }

    pub fn apply(&self, settings: &mut Value) -> Result<()> {
        for &(section, field, ref value) in &self.overrides {
            let parent = if section == "exploration" {
                &mut settings["search"]
            } else {
                &mut *settings
            };
            let fields = parent
                .as_object_mut()
                .ok_or("Expected a settings object.")?
                .entry(section)
                .or_insert_with(|| Value::Object(Default::default()));
            fields
                .as_object_mut()
                .ok_or_else(|| format!("Expected an object for {section}."))?
                .insert(field.into(), value.clone());
        }
        Ok(())
    }
}
