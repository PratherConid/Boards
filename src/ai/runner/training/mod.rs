//! Run orchestration, storage and training policy are native. The neural
//! process sees requests for a specific operation on a model or minibatch.
mod archive;
mod augmentation;
mod batches;
mod checkpoint;
mod cli;
mod collection;
mod data;
mod files;
mod fit;
mod identity;
mod logging;
mod metrics;
mod promotion;
mod run;
mod sampling;
mod settings;
mod store;

type Result<T> = std::result::Result<T, Box<dyn std::error::Error>>;

use crate::ai::runner;
pub(super) use cli::Args;
use data::{
    window::{Mode, ReplayBuffer},
    Records,
};
use logging::Log;
use run::Opened;
use run::Run;
pub(super) use settings::{Description, Settings};
use std::{
    path::{Path, PathBuf},
    time::Instant,
};
use store::{Report, Store};

pub(super) fn audit(root: PathBuf) -> Result<()> {
    println!("{}", archive::audit(&Store { root })?);
    Ok(())
}

fn new_folder(path: &Path) -> Result<PathBuf> {
    let target = std::path::absolute(path)?;
    let folder = files::directory(target.parent().ok_or("Invalid run parent.")?)?
        .join(target.file_name().ok_or("Invalid run name.")?);
    if folder.is_symlink() {
        return Err("Choose a new directory for this run.".into());
    }
    Ok(folder)
}

/// The prepared pool supplies the training and evaluation schedules.
/// Only self-play carries live games between iterations.
struct Play<'a> {
    run: &'a Run,
    store: &'a Store,
    runtime: &'a runner::runtime::Runtime,
    pool: runner::schedule::Pool,
    generator: runner::driver::Driver,
}

pub(super) fn train(args: Args) -> Result<()> {
    args.runtime.validate()?;
    args.check_offline(args.offline())?;
    let rt = &args.runtime;
    let root = if args.resume {
        runner::output_directory(&args.run)?
    } else {
        new_folder(&args.run)?
    };
    let store = Store { root };
    let log = Log::start(&args, &store);
    let Opened {
        run,
        model,
        mut learner,
        writer,
        pool,
    } = run::open(&store, &args)?;
    log.setup(&args, &run);
    let cfg = &run.settings;
    let mut state = writer.latest(&run.id)?;
    if state.progress.iteration >= args.iterations.get() {
        log.line(format_args!(
            "Already committed through iteration {}.",
            state.progress.iteration
        ));
        return Ok(());
    }
    if state.progress.candidate.is_some() {
        learner.restore(
            &store.root.join(checkpoint::OPTIMIZER),
            &store.root.join(checkpoint::MODEL),
        )?;
    } else if args.resume && run.warm {
        run::load_weights(
            &mut learner,
            &store.root.join(checkpoint::INITIAL),
            &run.spec,
        )?;
    }
    if let Some(rate) = args.learning_rate() {
        state.fit.set_learning_rate(rate);
    }
    let records = Records::new(&model, cfg);
    let mut buffer = ReplayBuffer::open(records, &store, &state, state.fit.pending_game())?;
    if state.progress.iteration > 0 {
        let (steps, samples) = state.fit.totals();
        log.restored(&state.progress, buffer.restored(), steps, samples);
    }
    let mut play = Play {
        run: &run,
        store: &store,
        runtime: rt,
        pool,
        generator: Default::default(),
    };
    while state.progress.iteration < args.iterations.get() {
        let mut progress = state.progress;
        let started = Instant::now();
        let work = store.iteration(progress.iteration + 1);
        let log = log.iteration(&work, args.iterations.get());
        let collected = play.collect(&work, &mut buffer.records, &progress, log)?;
        let games = collected.games.len();
        let window = buffer.freeze(&work, &run, collected.games, state.fit.pending_game())?;
        log.data(games, &window, cfg.training.min_rows);
        let fit = state.fit.optimize(&mut learner, cfg, &window, log)?;
        if !fit.trained && window.mode == Mode::Offline {
            return Err(format!(
                "Frozen dataset cannot produce an update ({}). Check split and samplesPerFresh.",
                fit.training["constraint"]
            )
            .into());
        }
        if fit.trained {
            state.fit.save(&mut learner, &store, work.number, &run)?;
        }
        let candidate = fit.trained.then_some(work.number).or(progress.candidate);
        let save =
            candidate.filter(|_| work.keep_model(cfg.training.saves_every, args.iterations.get()));
        if let Some(n) = save {
            log.line(format_args!(
                "Saving model {n} as models/{:06}.pt and models/{:06}.onnx",
                work.number, work.number
            ));
        }
        let evaluation = cfg.evaluation.as_ref().filter(|_| fit.trained);
        work.export(&store, save, evaluation.is_some(), |path| {
            state.fit.export_onnx(&mut learner, &run, path, &window)
        })?;
        let (promoted, matches) = match evaluation {
            Some(gate) => {
                let (passed, reports) = play.compare(gate, &work, progress.incumbent, log)?;
                (Some(passed), reports)
            }
            None => (None, vec![]),
        };
        progress.iteration = work.number;
        progress.games = progress
            .games
            .checked_add(games)
            .ok_or("Game count overflow.")?;
        progress.next_task = collected.next_task;
        progress.candidate = candidate;
        if promoted == Some(true) {
            progress.incumbent = candidate;
        }
        if save.is_some() {
            progress.exported = Some(work.number);
        }
        writer.publish(
            &mut state,
            &work,
            Report {
                progress,
                collection: collected.report,
                dataset: window.dataset,
                training: &fit.training,
                validation: &fit.validation,
                workers: rt.workers,
                slots: rt.slots,
                batch: rt.batch_size,
                promoted,
                matches,
            },
        )?;
        let update = match promoted {
            Some(passed) => format!("   promoted={passed}"),
            None if fit.trained => String::new(),
            None => format!("   no update   constraint={}", fit.training["constraint"]),
        };
        let (steps, samples) = state.fit.totals();
        log.line(format_args!(
            "Committed iteration {}   total games={}   total steps={steps}   total samples={samples}   elapsed={:.2}s{update}",
            work.number, progress.games, started.elapsed().as_secs_f64()
        ));
    }
    Ok(())
}
