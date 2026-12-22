//! Run orchestration, storage and training policy are native. The neural
//! process sees requests for a specific operation on a model or minibatch.
mod archive;
mod batches;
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
    window::{Mode, ReplayBuffer, Snapshot},
    Records,
};
use fit::Trainer;
use logging::Log;
use run::Opened;
pub(super) use run::Run;
use serde_json::json;
use std::{
    path::{Path, PathBuf},
    time::Instant,
};
use store::Store;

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

pub(super) fn train(args: Args) -> Result<()> {
    args.runtime.validate()?;
    args.check_offline(!args.retrain.is_empty())?;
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
        mut writer,
    } = run::open(&store, &args)?;
    log.setup(&args, &run);
    let cfg = &run.settings;
    let data = store.data();
    let records = Records::new(&data, &model, cfg);
    let (mut progress, mut trainer, mut buffer) = if let Some(commit) = writer.latest(&run.id)? {
        let work = store.iteration(commit.progress.iteration);
        let snapshot: Snapshot = files::read(&work.folder.join("dataset.json"))?;
        let trainer = Trainer::restore(learner, &work, args.learning_rate())?;
        let (steps, samples) = trainer.totals();
        log.restored(&commit.progress, &snapshot, steps, samples);
        (
            commit.progress,
            trainer,
            ReplayBuffer::open(records, &store, Some(snapshot)),
        )
    } else {
        if args.resume {
            run::load_weights(&mut learner, &store.root.join("initial.pt"), &run.spec)?;
        }
        (
            Default::default(),
            Trainer::new(learner, cfg),
            ReplayBuffer::open(records, &store, None),
        )
    };
    if progress.iteration >= args.iterations.get() {
        log.line(format_args!(
            "Already committed through iteration {}.",
            progress.iteration
        ));
        return Ok(());
    }
    let mut collector = collection::Collector::new(&run, &store, rt);
    while progress.iteration < args.iterations.get() {
        let started = Instant::now();
        let work = store.iteration(progress.iteration + 1);
        let log = log.iteration(&work, args.iterations.get());
        files::directory(&work.folder)?;
        let collected = collector.collect(&work, &mut buffer.records, &progress, log)?;
        let games = collected.games.len();
        let mut window = buffer.freeze(
            &work,
            cfg.seed,
            &run.catalog,
            collected.games,
            !run.retrain.is_empty(),
        )?;
        log.data(games, &window, cfg.training.min_rows);
        let fit = trainer.optimize(cfg, &mut window, log)?;
        if !fit.trained && window.mode == Mode::Offline {
            return Err(format!(
                "Frozen dataset cannot produce an update ({}). Check split and samplesPerFresh.",
                fit.training["constraint"]
            )
            .into());
        }
        files::save(
            &work.folder.join("metrics.json"),
            &json!({
                "collection":collected.report,"training":fit.training,"validation":fit.validation,
                "workers":rt.workers,"slots":rt.slots,"batch":rt.batch_size,
            }),
        )?;
        trainer.save(&work)?;
        let promoted = if fit.trained {
            log.line(format_args!("Exporting candidate.pt and candidate.onnx"));
            trainer.export(&run, &work, &mut window, fit.weights)?;
            Some(promotion::compare(
                rt,
                &run,
                &store,
                &work,
                progress.incumbent,
                log,
            )?)
        } else {
            None
        };
        progress = writer.publish(
            &run.id,
            &work,
            progress,
            games,
            collected.next_task,
            promoted,
        )?;
        let update = match promoted {
            Some(passed) if cfg.evaluation.is_some() => format!("   promoted={passed}"),
            Some(_) => String::new(),
            None => format!("   no update   constraint={}", fit.training["constraint"]),
        };
        let (steps, samples) = trainer.totals();
        log.line(format_args!(
            "Committed iteration {}   total games={}   total steps={steps}   total samples={samples}   elapsed={:.2}s{update}",
            work.number, progress.games, started.elapsed().as_secs_f64()
        ));
    }
    Ok(())
}
