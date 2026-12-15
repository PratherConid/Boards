//! Self-play and paired evaluation. Each worker owns its rules,
//! sampler and trees. The queue carries encoded vertices only.
mod options;
mod play;
mod targets;
#[cfg(test)]
mod tests;

use super::{
    batch,
    model::{Inference, Input, Metrics, Model},
    Evaluate, Evaluator, ModelSpec,
};
use crate::{with_game, GameOperation, Result};
use options::{Options, HELP};
use serde_json::json;
use std::{
    fs::File,
    io::{self, BufWriter, Write},
    sync::mpsc::sync_channel,
    thread::{self, JoinHandle},
    time::Instant,
};

struct Player {
    random: bool,
    evaluator: Evaluator,
}

struct ModelForGame;

impl GameOperation for ModelForGame {
    type Output = Option<ModelSpec>;

    fn apply<G: Evaluate + 'static>(self, _game: G) -> Result<Self::Output> {
        Ok(G::MODEL)
    }
}

fn load(name: &str, spec: Option<ModelSpec>) -> Result<Model> {
    let spec = spec.ok_or("No neural evaluator for this game.")?;
    let checkpoint = if name == "bundled" {
        json!("bundled")
    } else {
        let data = std::fs::read(name).map_err(|e| format!("Cannot read {name}: {e}"))?;
        serde_json::from_slice(&data).map_err(|e| e.to_string())?
    };
    spec.load(checkpoint)
}

enum Service {
    Heuristic,
    Random,
    Shared(batch::Client, JoinHandle<Metrics>),
    Local(Model),
}

impl Service {
    fn new(name: &str, o: &Options, spec: Option<ModelSpec>) -> Result<Self> {
        Ok(match name {
            "random" => Self::Random,
            "heuristic" => Self::Heuristic,
            _ if o.batch => {
                let (client, thread) =
                    batch::serve(Inference::new(load(name, spec)?, 524288), o.workers);
                Self::Shared(client, thread)
            }
            _ => Self::Local(load(name, spec)?),
        })
    }

    fn player(&self) -> Player {
        Player {
            random: matches!(self, Self::Random),
            evaluator: match self {
                Self::Shared(client, _) => Evaluator::Shared(client.clone()),
                Self::Local(model) => Evaluator::local(model.clone()),
                _ => Evaluator::Heuristic,
            },
        }
    }
}

fn predict(path: &str) -> Result<()> {
    let spec = with_game(options::default_config(), ModelForGame)?;
    let mut inference = Inference::new(load(path, spec)?, 0);
    let inputs: Vec<Input> = serde_json::from_reader(io::stdin()).map_err(|e| e.to_string())?;
    if inputs.iter().any(Vec::is_empty) {
        return Err("Empty feature table.".into());
    }
    let results = inference
        .batch(inputs)
        .into_iter()
        .map(|p| json!({"logits":p.logits,"value":p.value}))
        .collect::<Vec<_>>();
    println!("{}", json!(results));
    Ok(())
}

#[derive(Default)]
struct Totals {
    samples: usize,
    plies: usize,
    visits: [u64; 2],
    searches: [u64; 2],
    wins: [usize; 2],
    latency: [Vec<u64>; 2],
}

impl Totals {
    fn add(&mut self, record: &play::Record, paired: bool) {
        self.samples += record.samples();
        self.plies += record.plies;
        for k in 0..2 {
            self.visits[k] += record.visits[k];
            self.searches[k] += record.searches[k];
            self.latency[k].extend(&record.latency_us[k]);
        }
        if paired {
            if let [winner] = record.result.winners.as_slice() {
                self.wins[(record.index + winner.index()) % 2] += 1;
            }
        }
    }
}

fn generate(o: &Options) -> Result<()> {
    let started = Instant::now();
    // Each invocation uses one game, possibly across several board sizes.
    // Resolve its model contract once, before creating the output file.
    let spec = with_game(o.configurations[0].clone(), ModelForGame)?;
    let services = [
        Service::new(&o.model, o, spec)?,
        Service::new(o.against.as_deref().unwrap_or("heuristic"), o, spec)?,
    ];
    let mut file = o
        .output
        .as_ref()
        .map(|path| {
            File::create_new(path)
                .map(BufWriter::new)
                .map_err(|e| format!("Cannot create {path}: {e}"))
        })
        .transpose()?;
    let mut stats = Totals::default();
    let mut metrics = vec![];
    thread::scope(|scope| -> Result<()> {
        let mut handles = vec![];
        let (tx, rx) = sync_channel(o.workers);
        for worker in 0..o.workers {
            let send = tx.clone();
            let mut players = services.each_ref().map(Service::player);
            handles.push(scope.spawn(move || {
                for index in (worker..o.games).step_by(o.workers) {
                    if send.send(play::play(o, index, &mut players)).is_err() {
                        break;
                    }
                }
                players
                    .into_iter()
                    .filter_map(|p| match p.evaluator {
                        Evaluator::Local(inference) => Some(inference.metrics),
                        _ => None,
                    })
                    .collect::<Vec<_>>()
            }));
        }
        drop(tx);
        for reply in rx {
            let record = reply?;
            stats.add(&record, o.against.is_some());
            if let Some(writer) = &mut file {
                serde_json::to_writer(&mut *writer, &record).map_err(|e| e.to_string())?;
                writer.write_all(b"\n").map_err(|e| e.to_string())?;
            }
        }
        for handle in handles {
            metrics.extend(handle.join().map_err(|_| "Game worker failed.")?);
        }
        Ok(())
    })?;
    if let Some(mut writer) = file {
        writer.flush().map_err(|e| e.to_string())?;
    }
    for service in services {
        let Service::Shared(client, thread) = service else {
            continue;
        };
        drop(client);
        metrics.push(thread.join().map_err(|_| "Evaluator failed.")?);
    }
    let latency = stats.latency.map(|mut samples| {
        samples.sort_unstable();
        let quantile = |p| samples.get(samples.len() * p / 100).copied();
        json!({"p50":quantile(50usize), "p95":quantile(95usize)})
    });
    let seconds = started.elapsed().as_secs_f64();
    let results = o.against.as_ref().map(|_| json!({
        "wins":stats.wins[0], "losses":stats.wins[1], "draws":o.games - stats.wins.iter().sum::<usize>(),
    }));
    println!(
        "{}",
        json!({
            "games":o.games,"plies":stats.plies,"samples":stats.samples,"seconds":seconds,
            "visits":stats.visits,"searches":stats.searches,"workers":o.workers,
            "visitsPerSecond":stats.visits.iter().sum::<u64>() as f64 / seconds,
            "inference":metrics,"results":results,"latencyUs":latency,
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
        Some("predict") if args.next().as_deref() == Some("--model") => {
            predict(&args.next().ok_or("Missing model path.")?)
        }
        Some("selfplay") => generate(&Options::parse(true, args)?),
        Some("match") => generate(&Options::parse(false, args)?),
        _ => Err(HELP.into()),
    }
}
