//! Streaming JSON Lines interface for verification, feature extraction and review.
use super::{
    encoding::EncoderArgs,
    game_record::score_margins,
    lineup::Selection,
    record::Record,
    replay::{Collect, Decoded, PolicyRows, Replay},
};
use crate::{
    ai::{ports::horizons, targets::NetworkHeads},
    Result,
};
use serde::{ser::SerializeMap, Serializer};
use serde_json::Value;
use std::{
    collections::HashSet,
    io::{self, BufRead, Write},
};

#[derive(clap::Args)]
#[command(mut_arg("ply_bound_by_num_node", |a| a.requires("audit")))]
pub struct Args {
    /// JSONL game records. Reads standard input when omitted.
    #[arg(long, value_name = "FILE")]
    input: Option<String>,
    /// Include observations and training targets. Final labels are in fixed seat order.
    #[arg(long, conflicts_with = "extract")]
    features: bool,
    /// Show current and K subsequent non-forced search policies, even without an encoder.
    #[arg(long, conflicts_with_all = ["extract", "learner"], value_name = "K")]
    future_actions: Option<usize>,
    /// Write one game as a Boards save file.
    #[arg(long, value_names = ["INDEX", "FILE"], num_args = 2, action = clap::ArgAction::Set)]
    extract: Vec<String>,
    /// Regenerate each start using a game generator, source generator or saved run.json.
    #[arg(long, value_name = "FILE")]
    audit: Option<String>,
    #[command(flatten)]
    generation: super::cli::GeneratorArgs,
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
    let (learner, heads) = if let Some(path) = &args.learner {
        let data = std::fs::read(path).map_err(|e| format!("Cannot open {path}: {e}"))?;
        let mut run: Value = serde_json::from_slice(&data).map_err(|e| e.to_string())?;
        let heads = serde_json::from_value(run["spec"]["network"]["heads"].take())
            .map_err(|e| format!("Invalid learner heads: {e}"))?;
        (Some(crate::ai::ModelSpec::read(run["spec"].take())?), heads)
    } else {
        let mut heads = NetworkHeads::for_replay();
        heads.future_actions = args.future_actions.unwrap_or_default();
        (None, heads)
    };
    let pool = args
        .audit
        .as_deref()
        .map(|path| args.generation.read_sources(path).map(|s| s.pool))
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
        if let Some(pool) = &pool {
            super::regenerate::check(pool, &game)
                .map_err(|e| format!("Source audit of task {}: {e}", game.index))?;
        }
        let mut policies =
            (!args.features && args.future_actions.is_some()).then(PolicyRows::default);
        let decoded = Replay {
            record: &game,
            collect: match &mut policies {
                Some(rows) => Collect::Policies(heads.future_action_count(), rows),
                None if args.features => Collect::Features(&heads),
                None => Collect::Verify,
            },
            learner: learner.as_ref(),
            teacher: args.teacher.as_ref(),
            encoder: &args.encoder,
        }
        .execute()?;
        if extract.is_some() {
            snapshot = Some(super::branch::snapshot(&game));
        } else {
            write_summary(&mut writer, &game, decoded, policies, &heads)
                .map_err(|e| e.to_string())?;
            writeln!(writer).map_err(|e| e.to_string())?;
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

/// Serialize the original f32 labels directly, with the same precision as the
/// trajectory. Only the standalone JSON command flattens decision prefixes.
fn write_summary(
    writer: &mut impl Write,
    r: &Record,
    decoded: Option<Decoded>,
    policy_rows: Option<PolicyRows>,
    heads: &NetworkHeads,
) -> serde_json::Result<()> {
    let mut serializer = serde_json::Serializer::new(writer);
    let mut summary = serializer.serialize_map(None)?;
    let future_count = heads.future_action_count();
    summary.serialize_entry("index", &r.index)?;
    summary.serialize_entry("samples", &r.samples())?;
    summary.serialize_entry("utility", &r.utility)?;
    summary.serialize_entry("utilities", &r.utilities)?;
    if let Some(decoded) = decoded {
        let mut policies = vec![];
        summary.serialize_entry("topology", &decoded.game.topology)?;
        summary.serialize_entry("contract", &decoded.contract)?;
        let pairs = &decoded.game.terminal.pairwise_ahead;
        summary.serialize_entry("pairwiseAhead", pairs)?;
        if let Some(points) = &decoded.game.terminal.scores {
            summary.serialize_entry("scores", points)?;
            summary.serialize_entry("scoreScale", &decoded.game.score_scale)?;
            if !pairs.is_empty() && decoded.contract.layout.outputs.margin_bins() > 0 {
                summary
                    .serialize_entry("scoreMargins", &score_margins(points).collect::<Vec<_>>())?;
            }
        }
        let mut features = vec![];
        let mut temporal = vec![vec![]; horizons().len()];
        let mut scores = vec![];
        let mut variance = vec![];
        let mut future = vec![vec![]; heads.future_plies.len()];
        for sample in decoded.game.samples() {
            let decision = sample.decision;
            let targets = &decision.temporal;
            for pick in sample.picks() {
                features.push(&pick.row.features);
                policies.push(
                    (0..=future_count)
                        .map(|k| pick.policy(k))
                        .collect::<Vec<_>>(),
                );
                for (i, rows) in temporal.iter_mut().enumerate() {
                    rows.push(&targets.outcomes[i * pairs.len()..(i + 1) * pairs.len()]);
                }
                if heads.variance_time {
                    variance.push(&targets.variance_time);
                }
                if heads.temporal_score {
                    scores.push((!targets.scores.is_empty()).then(|| {
                        targets
                            .scores
                            .chunks_exact(decoded.game.outputs.scores.len())
                            .zip(targets.score_valid)
                            .map(|(points, valid)| valid.then_some(points))
                            .collect::<Vec<_>>()
                    }));
                }
                for (rows, board) in future.iter_mut().zip(&decision.future) {
                    rows.push(board.as_ref());
                }
            }
        }
        let temporal = horizons()
            .iter()
            .map(|(name, _)| name)
            .zip(temporal)
            .collect::<std::collections::BTreeMap<_, _>>();
        summary.serialize_entry("policyTargets", &policies)?;
        summary.serialize_entry("temporalTargets", &temporal)?;
        if heads.temporal_score && decoded.game.terminal.scores.is_some() {
            summary.serialize_entry("temporalScores", &scores)?;
        }
        if heads.variance_time && !pairs.is_empty() {
            summary.serialize_entry("varianceTime", &variance)?;
        }
        if !future.is_empty() {
            let future = heads
                .future_plies
                .iter()
                .zip(future)
                .collect::<std::collections::BTreeMap<_, _>>();
            summary.serialize_entry("futureOccupancy", &future)?;
        }
        summary.serialize_entry("features", &features)?;
    } else if let Some(rows) = policy_rows {
        let policies = rows
            .indices
            .iter()
            .map(|&i| {
                (0..=future_count)
                    .map(|k| rows.policies.at(i, k))
                    .collect::<Vec<_>>()
            })
            .collect::<Vec<_>>();
        summary.serialize_entry("policyTargets", &policies)?;
    }
    summary.end()
}
