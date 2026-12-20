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
use cli::Args;
use data::{
    features::Cache,
    window::{Dataset, Snapshot},
};
use fit::Trainer;
use run::Opened;
use serde_json::json;
use std::path::{Path, PathBuf};
use store::Store;

pub(super) fn train(args: impl Iterator<Item = String>) -> Result<()> {
    let args: Vec<_> = args.collect();
    if args.iter().any(|a| matches!(a.as_str(), "-h" | "--help")) {
        println!("{}", cli::HELP);
        return Ok(());
    }
    execute(Args::parse(args.into_iter())?)
}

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

fn execute(args: Args) -> Result<()> {
    let rt = &args.runtime;
    let root = if args.resume {
        runner::output_directory(&args.run)?
    } else {
        new_folder(&args.run)?
    };
    let store = Store { root };
    let Opened {
        run,
        contract,
        mut learner,
        mut writer,
    } = run::open(&store, &args)?;
    let cfg = &run.settings;
    let data = store.data();
    let (mut progress, mut trainer, mut dataset) = if let Some(commit) = writer.latest(&run.id)? {
        let work = store.iteration(commit.progress.iteration);
        let snapshot: Snapshot = files::read(&work.folder.join("dataset.json"))?;
        (
            commit.progress,
            Trainer::restore(learner, &work, &commit.files["state.pt"])?,
            Dataset::open(&data, snapshot.split_history, snapshot.games)?,
        )
    } else {
        if args.resume {
            run::load_weights(
                &mut learner,
                &store.root.join("initial.pt"),
                &run.initial_weights,
                &run.spec,
            )?;
        }
        (
            Default::default(),
            Trainer::new(learner, cfg),
            Dataset::open(&data, run.initial_split.clone(), vec![])?,
        )
    };
    if progress.iteration >= args.iterations {
        println!(
            "Already committed through iteration {}.",
            progress.iteration
        );
        return Ok(());
    }
    let mut cache = Cache::new(
        &data,
        &contract,
        cfg.training.policy_target,
        cfg.training.cache_mib << 20,
    );
    while progress.iteration < args.iterations {
        let work = store.iteration(progress.iteration + 1);
        files::directory(&work.folder)?;
        let collected = collection::collect(&run, &store, &work, &contract, &progress, rt)?;
        let games = collected.games.len();
        let window = dataset.freeze(
            &work,
            cfg,
            &run.catalog,
            collected.games,
            !run.retrain.is_empty(),
        )?;
        println!(
            "Verified {} games   {} fresh training rows   {} in window",
            games,
            window.fresh_rows,
            window.games.len()
        );
        let fit = trainer.optimize(cfg, &window, &mut cache)?;
        if !fit.trained && !run.retrain.is_empty() {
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
            trainer.export(&run, &work, &window, &mut cache, fit.weights)?;
            Some(promotion::compare(
                rt,
                &run,
                &store,
                &work,
                progress.incumbent.as_ref(),
            )?)
        } else {
            None
        };
        progress = writer.publish(&run.id, &work, progress, promoted)?;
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
