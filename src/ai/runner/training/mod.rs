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
use run::Opened;
pub(super) use run::Run;
use serde_json::json;
use std::path::{Path, PathBuf};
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
    let Opened {
        run,
        model,
        mut learner,
        mut writer,
    } = run::open(&store, &args)?;
    let cfg = &run.settings;
    let data = store.data();
    let records = Records::new(&data, &model, cfg);
    let (mut progress, mut trainer, mut buffer) = if let Some(commit) = writer.latest(&run.id)? {
        let work = store.iteration(commit.progress.iteration);
        let snapshot: Snapshot = files::read(&work.folder.join("dataset.json"))?;
        (
            commit.progress,
            Trainer::restore(learner, &work, args.learning_rate())?,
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
        println!(
            "Already committed through iteration {}.",
            progress.iteration
        );
        return Ok(());
    }
    while progress.iteration < args.iterations.get() {
        let work = store.iteration(progress.iteration + 1);
        files::directory(&work.folder)?;
        let collected =
            collection::collect(&run, &store, &work, &mut buffer.records, &progress, rt)?;
        let games = collected.games.len();
        let mut window = buffer.freeze(
            &work,
            cfg.seed,
            &run.catalog,
            collected.games,
            !run.retrain.is_empty(),
        )?;
        println!(
            "Verified {} games   {} fresh training rows   {} total   {} in window",
            games,
            window.fresh_rows,
            window.total_rows,
            window.training_rows()
        );
        if window.mode == Mode::Collecting {
            println!("Waiting for {} training rows.", cfg.training.min_rows);
        }
        let fit = trainer.optimize(cfg, &mut window)?;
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
            let held = &fit.validation["overall"];
            let detail = if held.is_null() {
                "unavailable".into()
            } else {
                format!("policy {} value {}", held["policy"], held["value"])
            };
            println!(
                "Training   steps {}   rows {}   loss {}   validation {detail}",
                fit.training["steps"], fit.training["samples"], fit.training["loss"]
            );
            trainer.export(&run, &work, &mut window, fit.weights)?;
            Some(promotion::compare(
                rt,
                &run,
                &store,
                &work,
                progress.incumbent,
            )?)
        } else {
            None
        };
        progress = writer.publish(&run.id, &work, progress, games, promoted)?;
        match promoted {
            Some(passed) => println!("Committed iteration {}   promoted {passed}", work.number),
            None => println!(
                "Committed collection {} without an update ({})",
                work.number, fit.training["constraint"]
            ),
        }
    }
    Ok(())
}
