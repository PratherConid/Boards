//! Streaming JSON Lines interface for verification, feature extraction and review.
use super::{
    encoding::EncoderArgs,
    game_record::PolicyTarget,
    lineup::Selection,
    record::Record,
    replay::{Decoded, Replay},
    Contract,
};
use crate::{
    ai::{ports::horizons, selfplay::Weights},
    Result,
};
use serde_json::{json, Value};
use std::{
    collections::HashSet,
    io::{self, BufRead, Write},
};

#[derive(clap::Args)]
pub struct Args {
    /// JSONL game records. Reads standard input when omitted.
    #[arg(long, value_name = "FILE")]
    input: Option<String>,
    /// Include observations, policy labels and value targets.
    #[arg(long, conflicts_with = "extract")]
    features: bool,
    /// Write one game as a Boards save file.
    #[arg(long, value_names = ["INDEX", "FILE"], num_args = 2, action = clap::ArgAction::Set)]
    extract: Vec<String>,
    /// Independently regenerate the starting position using this recipe.
    #[arg(long, value_name = "FILE")]
    audit: Option<String>,
    /// Verify that the recorded teacher matches this player selection.
    #[arg(long, value_name = "JSON", value_parser = super::cli::parse_json::<Selection>)]
    teacher: Option<Selection>,
    /// Use the learner specification from a saved run.json.
    #[arg(long, value_name = "FILE", conflicts_with_all = ["id", "options", "GoInputs"])]
    learner: Option<String>,
    #[command(flatten, next_help_heading = "Learner inputs")]
    encoder: EncoderArgs,
}

pub fn run(args: Args) -> Result<()> {
    let extract = match args.extract.as_slice() {
        [index, file] => Some((
            index.parse::<usize>().map_err(|_| "Invalid game index.")?,
            file,
        )),
        _ => None,
    };
    let learner = if let Some(path) = &args.learner {
        let data = std::fs::read(path).map_err(|e| format!("Cannot open {path}: {e}"))?;
        let mut run: Value = serde_json::from_slice(&data).map_err(|e| e.to_string())?;
        Some(Contract::read(run["spec"].take())?)
    } else {
        None
    };
    let recipes = args
        .audit
        .as_deref()
        .map(super::schedule::Pool::read)
        .transpose()?;
    let input: Box<dyn BufRead> = match args.input {
        Some(path) => {
            let file =
                std::fs::File::open(&path).map_err(|e| format!("Cannot open {path}: {e}"))?;
            Box::new(io::BufReader::new(file))
        }
        None => Box::new(io::stdin().lock()),
    };
    let mut snapshot = None;
    let mut seen = HashSet::new();
    let mut writer = io::BufWriter::new(io::stdout().lock());
    for line in input.lines() {
        let game: Record = serde_json::from_str(&line.map_err(|e| e.to_string())?)
            .map_err(|e| format!("Invalid training record: {e}"))?;
        if !seen.insert((game.run.clone(), game.split.clone(), game.index)) {
            return Err(format!("Duplicate task {}.", game.index));
        }
        if let Some((index, _)) = &extract {
            if *index != game.index {
                continue;
            }
            if snapshot.is_some() {
                return Err("Ambiguous game index.".into());
            }
        }
        if let Some(pool) = &recipes {
            super::regenerate::check(pool, &game)
                .map_err(|e| format!("Recipe audit of task {}: {e}", game.index))?;
        }
        let mut policies = vec![];
        let decoded = Replay {
            record: &game,
            policy: args.features.then_some(PolicyTarget::Lcb),
            observe: &mut |_, weights| policies.push(weights),
            learner: learner.as_ref(),
            teacher: args.teacher.as_ref(),
            encoder: &args.encoder,
        }
        .execute()?;
        if extract.is_some() {
            snapshot = Some(super::branch::snapshot(&game));
        } else {
            let summary = summary(&game, decoded, policies);
            writeln!(writer, "{summary}").map_err(|e| e.to_string())?;
        }
    }
    if seen.is_empty() {
        return Err("No training records.".into());
    }
    if let Some((index, path)) = extract {
        let saved = snapshot.ok_or_else(|| format!("No game at index {index}."))?;
        let mut file = super::create_records(path.as_ref())?;
        serde_json::to_writer_pretty(&mut file, &saved).map_err(|e| e.to_string())?;
        file.flush().map_err(|e| e.to_string())?;
    }
    writer.flush().map_err(|e| e.to_string())
}

/// Flatten only for consumers of the standalone JSON command.
fn summary(r: &Record, decoded: Option<Decoded>, policies: Vec<Weights>) -> Value {
    let mut summary = json!({"index":r.index,"samples":r.samples(),"setupDigest":r.setup_digest});
    if let Some(decoded) = decoded {
        summary["policyTargets"] = json!(policies);
        summary["topology"] = json!(decoded.game.topology);
        summary["topologyGroup"] = json!(decoded.topology_group);
        summary["contract"] = json!(decoded.contract);
        summary["start"] = json!(decoded.start);
        summary["trajectory"] = json!(decoded.trajectory);
        summary["keys"] = json!(decoded.contract.keys());
        summary["lineage"] = json!(r.lineage());
        let mut values = vec![];
        let mut features = vec![];
        let mut temporal = vec![vec![]; horizons().len()];
        for decision in &decoded.game.decisions {
            for row in &decision.rows {
                values.push(&decision.utility);
                features.push(&row.features);
                let targets = decision.temporal.chunks_exact(decision.utility.len());
                for (rows, target) in temporal.iter_mut().zip(targets) {
                    rows.push(target);
                }
            }
        }
        summary["valueTargets"] = json!(values);
        for ((name, _), rows) in horizons().iter().zip(temporal) {
            summary["temporalTargets"][name] = json!(rows);
        }
        summary["features"] = json!(features);
    }
    summary
}
