//! Self-play and paired evaluation. Each worker owns its rules,
//! sampler and trees. The queue carries encoded vertices only.
mod branch;
mod decision;
mod encoding;
mod grid;
mod lineup;
mod options;
mod play;
mod python;
mod recipes;
mod record;
mod regenerate;
mod replay;
mod replay_cli;
mod schedule;
mod service;
mod streams;
mod targets;
#[cfg(test)]
mod tests;
mod topology;
mod verify;
mod worker;

use super::{Contract, Evaluate, Registry};
use crate::{with_game, GameOperation, Result};
use options::{Mode, Options, HELP};
use serde_json::json;
use service::{Player, Service};
use std::{
    fs::File,
    io::{BufWriter, Write},
    sync::mpsc::sync_channel,
    thread,
    time::Instant,
};

struct Describe<'a> {
    options: &'a Options,
    fixed_board: bool,
}
impl GameOperation for Describe<'_> {
    type Output = Contract;
    fn apply<G: Evaluate>(self, game: G) -> Result<Contract> {
        let registry = Registry::new(&game)?;
        let mut spec = self
            .options
            .encoder
            .configure(&game, &registry, None)?
            .contract;
        if let Some(grid) = &self.options.grid {
            grid.shape()?;
            // A sample identifies a program and its rule channels. It does
            // not bound the coordinates of future draws of that program.
            if self.fixed_board {
                grid.check(&game.info().board)?;
            }
            spec.grid = Some(grid.clone());
        }
        Ok(spec)
    }
}

fn describe(o: &Options) -> Result<()> {
    let mut contract: Option<Contract> = None;
    let mut sources = Vec::new();
    for (source, input) in o.pool.items.iter().enumerate() {
        let setup = input.resolve(source, [0; 2], o.branch)?;
        let next = with_game(
            setup.config,
            Describe {
                options: o,
                fixed_board: !input.resamples_board(),
            },
        )?;
        sources.push(json!({
            "recipe":setup.origin.recipe, "family":setup.origin.family,
            "lineage":setup.origin.lineage, "keys":next.keys(),
        }));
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
    println!("{}", json!({"spec":contract, "sources":sources}));
    Ok(())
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

fn create_records(path: &str) -> Result<BufWriter<File>> {
    use std::path::{absolute, Path};
    let path = absolute(path).map_err(|e| e.to_string())?;
    let root = Path::new(env!("CARGO_MANIFEST_DIR"))
        .canonicalize()
        .map_err(|e| e.to_string())?;
    let parent = path
        .parent()
        .ok_or("Invalid recording path.")?
        .canonicalize()
        .map_err(|e| e.to_string())?;
    if !parent.starts_with(root) {
        return Err("Write training records inside the Boards repository.".into());
    }
    File::create_new(parent.join(path.file_name().ok_or("Invalid file name.")?))
        .map(BufWriter::new)
        .map_err(|e| format!("Cannot create {}: {e}", path.display()))
}

fn generate(o: &Options) -> Result<()> {
    let started = Instant::now();
    let first = o.pool.resolve(o, o.index(0))?;
    let schedule = schedule::Schedule::new(first);
    let services = std::iter::once(&o.model)
        .chain(o.against.iter())
        .map(|name| Service::new(name, o))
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
        let (tx, rx) = sync_channel(o.workers);
        for _ in 0..o.workers {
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
        for reply in rx {
            let record = reply?;
            stats.add(&record, o.against.is_some());
            if let Some(writer) = &mut file {
                serde_json::to_writer(&mut *writer, &record).map_err(|e| e.to_string())?;
                writer
                    .write_all(b"\n")
                    .and_then(|_| writer.flush())
                    .map_err(|e| e.to_string())?;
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
    let outcomes = o.against.as_ref().map(|_| json!({
        "wins":stats.wins[0], "losses":stats.wins[1], "draws":o.games - stats.wins.iter().sum::<usize>(),
    }));
    println!(
        "{}",
        json!({
            "games":o.games,"plies":stats.plies,"samples":stats.samples,"seconds":seconds,
            "visits":stats.visits,"searches":stats.searches,"workers":o.workers,
            "visitsPerSecond":stats.visits.iter().sum::<u64>() as f64 / seconds,
            "inference":metrics,"playingSeconds":playing, "gamesPerWorker":o.slots,"rawOutcomes":outcomes,"latencyUs":latency,
        })
    );
    Ok(())
}

pub fn run(mut args: impl Iterator<Item = String>) -> Result<()> {
    match args.next().as_deref() {
        None | Some("--help" | "-h") => {
            println!("{HELP}");
            Ok(())
        }
        Some("inspect") => {
            let path = args
                .next()
                .filter(|_| args.next().is_none())
                .ok_or("Use inspect MODEL.onnx.")?;
            let bytes = std::fs::read(&path).map_err(|e| format!("Cannot read {path}: {e}"))?;
            println!("{}", super::onnx::inspect(&bytes)?);
            Ok(())
        }
        Some("grid") => grid::run(args),
        Some("preflight") => {
            let paired = match args.next().as_deref() {
                Some("train") => false,
                Some("match") => true,
                _ => return Err("Expected preflight train or preflight match.".into()),
            };
            grid::preflight(&Options::parse(Mode::Preflight { paired }, args)?, paired)
        }
        Some("replay") => replay_cli::run(args),
        Some("bind") => {
            let teacher = match args.next().as_deref() {
                Some("teacher") => true,
                Some("opponent") => false,
                _ => return Err("Expected bind teacher or bind opponent.".into()),
            };
            lineup::check(&Options::parse(Mode::Bind { teacher }, args)?, teacher)
        }
        Some("describe") => describe(&Options::parse(Mode::Describe, args)?),
        Some("selfplay") => generate(&Options::parse(Mode::Selfplay, args)?),
        Some("match") => generate(&Options::parse(Mode::Match, args)?),
        _ => Err(HELP.into()),
    }
}
