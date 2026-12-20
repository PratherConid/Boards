//! Self-play and paired evaluation. Each worker owns its rules,
//! sampler and trees. The queue carries encoded vertices only.
mod branch;
mod decision;
mod encoding;
mod evaluate;
mod game_record;
mod grid;
mod lineup;
mod options;
mod plan;
mod play;
mod python;
mod recipes;
mod record;
mod regenerate;
mod replay;
mod replay_cli;
mod runtime;
mod schedule;
mod service;
mod streams;
mod targets;
#[cfg(test)]
mod tests;
mod topology;
mod training;
mod verify;
mod worker;

use super::{Contract, Evaluate, Registry};
use crate::{GameOperation, Result};
use options::{Mode, Options, HELP};
use serde_json::{json, Value};
use service::{Player, Service};
use std::{
    fs::File,
    io::{BufWriter, Write},
    sync::mpsc::sync_channel,
    thread,
    time::Instant,
};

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

fn describe(
    pool: &schedule::Pool,
    encoder: &encoding::EncoderArgs,
    grid: Option<&super::grid::GridSpec>,
) -> Result<(Contract, Vec<recipes::Description>)> {
    if let Some(grid) = grid {
        grid.shape()?;
    }
    let mut contract: Option<Contract> = None;
    let mut sources = Vec::new();
    for (source, input) in pool.items.iter().enumerate() {
        let request = encoder.request(contract.as_ref(), grid);
        let (next, entry) = input
            .describe(request)
            .map_err(|e| format!("Source {source}: {e}"))?;
        sources.push(entry);
        if let Some(current) = &mut contract {
            if current.game != next.game
                || current.rules_revision != next.rules_revision
                || current.encoder != next.encoder
                || current.encoder_options != next.encoder_options
                || current.layout != next.layout
            {
                return Err("Sources need a common neural contract.".into());
            }
            for config in next.game_configs {
                if !current.game_configs.contains(&config) {
                    current.game_configs.push(config);
                }
            }
        } else {
            contract = Some(next);
        }
    }
    let contract = contract.ok_or("No model sources.")?;
    contract.check_rules()?;
    Ok((contract, sources))
}

#[derive(Default)]
struct Totals {
    samples: usize,
    plies: usize,
    visits: Vec<u64>,
    searches: Vec<u64>,
    wins: [usize; 2],
    latency: Vec<Vec<u64>>,
}

impl Totals {
    fn add(&mut self, record: &record::Record, paired: bool) {
        self.samples += record.samples();
        self.plies += record.plies;
        for k in 0..record.teachers.len() {
            self.visits[k] += record.visits[k];
            self.searches[k] += record.searches[k];
            self.latency[k].extend(&record.latency_us[k]);
        }
        if paired {
            if let Some(winner) = record.values.iter().position(|&v| v == 1.) {
                self.wins[record.seat_players[winner]] += 1;
            }
        }
    }
}

fn output_directory(path: &std::path::Path) -> Result<std::path::PathBuf> {
    let project = std::path::Path::new(env!("CARGO_MANIFEST_DIR"));
    let root = project.canonicalize().map_err(|e| e.to_string())?;
    let dir = path.canonicalize().map_err(|e| e.to_string())?;
    // Compare resolved paths, then use the project's spelling across the pipe.
    // Windows canonicalization adds a verbatim prefix that pathlib preserves.
    let relative = dir
        .strip_prefix(root)
        .map_err(|_| "Write training records inside the Boards repository.")?;
    Ok(project.join(relative))
}

fn create_records(path: &std::path::Path) -> Result<BufWriter<File>> {
    let path = std::path::absolute(path).map_err(|e| e.to_string())?;
    let parent = output_directory(path.parent().ok_or("Invalid recording path.")?)?;
    File::create_new(parent.join(path.file_name().ok_or("Invalid file name.")?))
        .map(BufWriter::new)
        .map_err(|e| format!("Cannot create {}: {e}", path.display()))
}

fn generate(options: Options) -> Result<Value> {
    generate_into(options, |_, _| Ok(()))
}

/// Publish each complete line for recovery before handing the same game to
/// its consumer. The channel bounds the number of finished games in flight.
fn generate_into(
    mut options: Options,
    mut accept: impl FnMut(record::Record, &[u8]) -> Result<()>,
) -> Result<Value> {
    options.prepare()?;
    let o = &options;
    let started = Instant::now();
    let first = o.pool.resolve(o, o.tasks.index(0))?;
    let schedule = schedule::Schedule::new(first);
    let services = std::iter::once(&o.model)
        .chain(o.against.iter())
        .map(|player| Service::new(player, &o.runtime))
        .collect::<Result<Vec<_>>>()?;
    let mut file = o.output.as_deref().map(create_records).transpose()?;
    let count = services.len();
    let mut stats = Totals {
        visits: vec![0; count],
        searches: vec![0; count],
        latency: vec![vec![]; count],
        ..Totals::default()
    };
    let ready = Instant::now();

    thread::scope(|scope| -> Result<()> {
        let (tx, rx) = sync_channel(o.runtime.workers);
        for _ in 0..o.runtime.workers {
            let send = tx.clone();
            let players = services
                .iter()
                .map(|s| s.player.clone())
                .collect::<Vec<_>>();
            let schedule = &schedule;
            scope.spawn(move || {
                if let Err(e) = worker::run(o, &players, schedule, &send) {
                    let _ = send.send(Err(e));
                }
            });
        }
        drop(tx);
        let mut line = Vec::new();
        for reply in rx {
            let record = reply?;
            stats.add(&record, o.plan.paired());
            if let Some(writer) = &mut file {
                line.clear();
                serde_json::to_writer(&mut line, &record).map_err(|e| e.to_string())?;
                line.push(b'\n');
                writer
                    .write_all(&line)
                    .and_then(|_| writer.flush())
                    .map_err(|e| e.to_string())?;
                accept(record, &line)?;
            }
        }
        Ok(())
    })?;
    if let Some(mut writer) = file {
        writer.flush().map_err(|e| e.to_string())?;
    }
    let playing = ready.elapsed().as_secs_f64();
    let mut metrics = vec![];
    for service in services {
        if let Some(report) = service.finish()? {
            metrics.push(report);
        }
    }
    let latency: Vec<_> = stats
        .latency
        .into_iter()
        .map(|mut samples| {
            samples.sort_unstable();
            let quantile = |p| samples.get(samples.len() * p / 100).copied();
            json!({"p50":quantile(50usize), "p95":quantile(95usize)})
        })
        .collect();
    let seconds = started.elapsed().as_secs_f64();
    // All terminal games, including automatic endings. The comparison layer
    // decides which reversed pairs supply evidence for model selection.
    let outcomes = o.plan.paired().then(|| json!({
        "wins":stats.wins[0], "losses":stats.wins[1], "draws":o.tasks.len() - stats.wins.iter().sum::<usize>(),
    }));
    Ok(json!({
        "games":o.tasks.len(),"plies":stats.plies,"samples":stats.samples,"seconds":seconds,
        "visits":stats.visits,"searches":stats.searches,"workers":o.runtime.workers,
        "visitsPerSecond":stats.visits.iter().sum::<u64>() as f64 / seconds,
        "inference":metrics,"playingSeconds":playing, "gamesPerWorker":o.runtime.slots,"rawOutcomes":outcomes,"latencyUs":latency,
    }))
}

pub fn run(mut args: impl Iterator<Item = String>) -> Result<()> {
    match args.next().as_deref() {
        None | Some("--help" | "-h") => {
            println!("{HELP}");
            Ok(())
        }
        Some("train") => training::train(args).map_err(|e| e.to_string()),
        Some(cmd @ ("archive" | "evaluate")) => {
            let path = args.next().ok_or(HELP)?;
            if args.next().is_some() {
                return Err(HELP.into());
            }
            if cmd == "archive" {
                return training::audit(path.into()).map_err(|e| e.to_string());
            }
            let report = evaluate::report(path.as_ref(), None)?;
            println!("{}", json!(report));
            Ok(())
        }
        Some("grid") => grid::run(args),
        Some("replay") => replay_cli::run(args),
        Some("describe") => {
            let o = Options::parse(Mode::Describe, args)?;
            let (spec, sources) = describe(&o.pool, &o.encoder, o.grid.as_ref())?;
            println!("{}", json!({"spec":spec,"sources":sources}));
            Ok(())
        }
        Some(command @ ("selfplay" | "match")) => {
            let mode = if command == "match" {
                Mode::Match
            } else {
                Mode::Selfplay
            };
            println!("{}", generate(Options::parse(mode, args)?)?);
            Ok(())
        }
        _ => Err(HELP.into()),
    }
}
