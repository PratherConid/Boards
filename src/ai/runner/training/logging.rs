//! Human-readable progress belongs to the training invocation. No console
//! settings or timers enter run.json, the sampler, or the saved games.
mod fitting;
mod selfplay;

use super::{
    data::window::{training_rows, Mode, Snapshot, Window},
    runner::recipes::configuration,
    store::{Iteration, Progress, Store},
    Args, Run,
};
use itertools::Itertools;
use serde_json::{json, Value};
use std::{
    fmt::Arguments,
    io::{self, Write},
    time::{Duration, Instant},
};

#[derive(Clone, Copy)]
pub struct Log {
    level: u8,
    interval: Duration,
    start: Instant,
    iteration: Option<usize>,
}

impl Log {
    pub fn start(args: &Args, store: &Store) -> Self {
        let log = Self {
            level: args.verbosity,
            interval: Duration::from_secs(args.progress_seconds.get()),
            start: Instant::now(),
            iteration: None,
        };
        let action = if args.resume {
            "Opening"
        } else {
            "Initializing"
        };
        log.line(format_args!(
            "{action} {}   training device={}",
            store.root.display(),
            args.runtime.device
        ));
        log
    }

    fn enabled(self) -> bool {
        self.level > 0
    }

    pub fn line(self, message: Arguments<'_>) {
        if self.enabled() {
            // A closed log reader must not stop an otherwise healthy run.
            let elapsed = self.start.elapsed().as_secs_f64();
            let mut out = io::stdout().lock();
            let _ = match self.iteration {
                Some(n) => writeln!(out, "[+{elapsed:.1}s iter {n}] {message}"),
                None => writeln!(out, "[+{elapsed:.1}s] {message}"),
            };
        }
    }

    pub fn setup(self, args: &Args, run: &Run) {
        if !self.enabled() {
            return;
        }
        let cfg = &run.settings;
        let rt = &args.runtime;
        self.line(format_args!(
            "Game={}   seed={}   modelSeed={}   encoder={}   network={}",
            run.spec["game"], cfg.seed, cfg.model_seed, cfg.encoder, cfg.network
        ));
        if let Some(grid) = run.spec.get("grid").filter(|v| !v.is_null()) {
            self.line(format_args!("Grid={grid}"));
        }
        if let Some(options) = run.spec.get("encoderOptions") {
            self.line(format_args!("Encoder options={options}"));
        }
        for (i, (source, description)) in cfg.sources.iter().zip(&run.catalog.sources).enumerate() {
            let recipe = configuration(&source.recipe);
            let board = if recipe["kind"] == "generated" {
                recipe.get("board")
            } else {
                recipe.get("cleg").or_else(|| recipe.get("dimensions"))
            };
            let board = board
                .map(|value| format!("   board={value}"))
                .unwrap_or_default();
            self.line(format_args!(
                "Source {i}   family={}   weight={}{}",
                json!(description.family),
                source.weight,
                board
            ));
            if let Some(generator) = &source.game_config_generator {
                self.line(format_args!("Source {i}   gameConfigGenerator={generator}"));
            }
        }
        if run.retrain.is_empty() {
            self.line(format_args!(
                "Self-play   workers={}   games/worker={}   inference workers=[{}]   inference batch={}   min rows={}",
                rt.workers, rt.slots, rt.inference_devices().join(", "),
                rt.batch_size, cfg.training.min_rows
            ));
        }
        self.line(format_args!(
            "Optimizer   batch={} decisions   max steps={}   samples/fresh={}   value targets={}   ownership weight={}",
            cfg.training.batch, cfg.training.steps, cfg.training.samples_per_fresh,
            json!(cfg.training.value_targets), cfg.training.ownership
        ));
        self.line(format_args!(
            "Keep exports every {} iterations and at iteration {}",
            cfg.training.saves_every, args.iterations
        ));
        let gpus = if rt.selfplay_gpus.is_empty() {
            String::new()
        } else {
            format!(" --selfplay-gpus {}", rt.selfplay_gpus.iter().join(","))
        };
        self.line(format_args!(
            "Resume with boards-ai train --run \"{}\" --resume --iterations {} --saves-every {} --device {} --python \"{}\" \
             --workers {} --games-per-worker {} --batch-size {} --nn-server-threads {}{gpus}",
            args.run.display(), args.iterations, cfg.training.saves_every, rt.device, rt.python, rt.workers, rt.slots,
            rt.batch_size, rt.nn_server_threads
        ));
    }

    pub fn restored(self, progress: &Progress, snapshot: &Snapshot, steps: usize, samples: usize) {
        if self.enabled() {
            self.line(format_args!(
                "Restored iteration {}   games={}   training rows={}   reloaded={}   total steps={steps}   total samples={samples}",
                progress.iteration, progress.games, snapshot.totals.training, training_rows(&snapshot.games)
            ));
        }
    }

    pub fn iteration(self, work: &Iteration, total: usize) -> Self {
        self.line(format_args!(
            "Iteration {}/{total}   directory={}",
            work.number,
            work.folder.display()
        ));
        Self {
            iteration: Some(work.number),
            ..self
        }
    }

    pub fn data(self, games: usize, window: &Window, min_rows: usize) {
        if !self.enabled() {
            return;
        }
        self.line(format_args!(
            "Verified games={games}   fresh training rows={}   total={}   in window={}",
            window.fresh_rows,
            window.total_rows,
            training_rows(window.games)
        ));
        if window.mode == Mode::Collecting {
            self.line(format_args!("Waiting for {min_rows} training rows."));
        }
        if let Some(sources) = window.coverage["sources"].as_array() {
            for source in sources.iter().filter(|s| s["train"] == 0) {
                self.line(format_args!(
                    "Source {} ({})   {}",
                    source["source"], source["family"], source["status"]
                ));
            }
        }
    }
}

fn number(value: &Value, decimals: usize) -> String {
    value
        .as_f64()
        .map(|n| format!("{n:.decimals$}"))
        .unwrap_or_else(|| "-".into())
}

fn eta(seconds: f64, fraction: f64) -> String {
    if fraction > 0. && fraction < 1. {
        let remaining = seconds * (1. - fraction) / fraction;
        if remaining < 1. {
            return "   ETA <1s".into();
        }
        format!("   ETA {remaining:.0}s")
    } else {
        String::new()
    }
}
