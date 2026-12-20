//! Initialize a complete run in a sibling staging directory. The model
//! catalog is derived solely from declarations, never from sampled boards.
use super::{
    cli::Args,
    data::{
        coverage::Catalog,
        splits::{History, Ledger},
    },
    files,
    identity::{self, compare, Bindings},
    runner::{
        self,
        python::{Learner, Session, Weights},
    },
    settings::Settings,
    store::{Store, Writer},
    Result,
};
use crate::ai::Contract;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{
    fs,
    path::{Path, PathBuf},
};

const FORMAT: &str = "boards-run-v7";

#[derive(Serialize, Deserialize)]
pub struct SourceFile {
    pub path: PathBuf,
    pub digest: String,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Run {
    format: String,
    pub id: String,
    pub settings: Settings,
    pub spec: Value,
    pub catalog: Catalog,
    pub versions: Value,
    pub device: String,
    pub opponent_bindings: Bindings,
    pub initial_split: History,
    optimizer: Value,
    pub initial_weights: String,
    pub warm: Option<String>,
    pub retrain: Vec<SourceFile>,
    streams: String,
    targets: String,
}

fn inputs(cfg: &Settings) -> Result<Vec<(&'static str, Value)>> {
    let mut files = vec![
        ("recipes.json", json!({"sources":cfg.sources})),
        ("model-configs.json", json!({"sources":cfg.model_sources()})),
    ];
    if let Some(gate) = &cfg.evaluation {
        files.push((
            "evaluation.json",
            json!({"sources":gate.sources(&cfg.sources)?}),
        ));
    }
    Ok(files)
}

pub struct Opened<'a> {
    pub writer: Writer<'a>,
    pub run: Run,
    pub contract: Contract,
    pub learner: Learner,
}

pub fn open<'a>(store: &'a Store, args: &Args) -> Result<Opened<'a>> {
    let session = Session::start(&args.runtime.python, &args.runtime.device)?;
    // A new run becomes lockable when its complete initial state is published.
    // On resume acquire the lock before reading any mutable state.
    let writer;
    let (run, contract, learner) = if args.resume {
        writer = store.writer()?;
        Run::resume(store, args, session)?
    } else {
        let initialized = initialize(store, args, session)?;
        writer = store.writer()?;
        initialized
    };
    Ok(Opened {
        writer,
        run,
        contract,
        learner,
    })
}

impl Run {
    pub fn read(store: &Store) -> Result<Self> {
        let run: Self = files::read(&store.root.join("run.json"))?;
        if run.format != FORMAT {
            return Err(format!("Expected a {FORMAT} run.").into());
        }
        for (name, value) in inputs(&run.settings)? {
            compare(&files::read(&store.root.join(name))?, &value, name)?;
        }
        Ok(run)
    }

    fn resume(
        store: &Store,
        args: &Args,
        mut session: Session,
    ) -> Result<(Self, Contract, Learner)> {
        let run = Self::read(store)?;
        args.check_offline(!run.retrain.is_empty())?;
        let saved = json!(run.settings);
        let requested = if let Some(config) = &args.config {
            json!(Settings::load(
                config,
                args,
                &mut session,
                !run.retrain.is_empty()
            )?)
        } else {
            let mut settings = saved.clone();
            args.apply(&mut settings)?;
            settings
        };
        compare(&saved, &requested, "settings")?;
        compare(&json!(run.device), &json!(args.runtime.device), "device")?;
        compare(
            &json!(run.opponent_bindings),
            &json!(identity::opponents(&run.settings)?),
            "opponentBindings",
        )?;
        let mut versions = identity::versions(&session)?;
        versions["commit"] = run.versions["commit"].clone();
        compare(&run.versions, &versions, "versions")?;
        compare(&run.optimizer, &session.optimizer, "optimizer")?;
        let contract = Contract::read(run.spec.clone())?;
        let learner = create(session, &run.spec, &contract, &run.settings)?;
        Ok((run, contract, learner))
    }
}

fn create(session: Session, spec: &Value, contract: &Contract, cfg: &Settings) -> Result<Learner> {
    Ok(session.create(
        spec,
        contract,
        cfg.model_seed,
        cfg.training.learning_rate,
        cfg.training.average_decay,
    )?)
}

pub fn load_weights(
    learner: &mut Learner,
    path: &Path,
    digest: &str,
    spec: &Value,
) -> Result<Value> {
    let metadata = learner.read_weights(path, digest)?;
    for name in [
        "game",
        "rulesRevision",
        "encoder",
        "encoderOptions",
        "layout",
        "network",
        "grid",
    ] {
        compare(&metadata["spec"][name], &spec[name], name)?;
    }
    learner.apply_weights()?;
    Ok(metadata)
}

fn initialize(
    store: &Store,
    args: &Args,
    mut session: Session,
) -> Result<(Run, Contract, Learner)> {
    if store.root.try_exists()? && fs::read_dir(&store.root)?.next().is_some() {
        return Err("Choose an empty run directory or use --resume.".into());
    }
    let config = args.config.as_ref().ok_or("Missing configuration.")?;
    let cfg = Settings::load(config, args, &mut session, !args.retrain.is_empty())?;
    let mut retrain = vec![];
    for path in &args.retrain {
        if fs::metadata(path)?.len() == 0 {
            return Err(format!("Empty retraining source {}", path.display()).into());
        }
        retrain.push(SourceFile {
            path: std::path::absolute(path)?,
            digest: files::hash(path)?,
        });
    }
    let pool = runner::schedule::Pool::new(cfg.model_sources())?;
    let (contract, mut sources) = runner::describe(&pool, &cfg.encoder(), cfg.grid.as_ref())?;
    let alternatives = sources.split_off(cfg.sources.len());
    let catalog = Catalog {
        sources,
        alternatives,
    };
    // Imported families may supply weights absent from the declared sources.
    let empty = Default::default();
    catalog.families(
        &[],
        if retrain.is_empty() {
            &cfg.training.family_weights
        } else {
            &empty
        },
    )?;
    let opponent_bindings = identity::opponents(&cfg)?;
    let mut spec = json!(contract);
    spec["network"] = cfg.network.clone();
    let versions = identity::versions(&session)?;
    let optimizer = session.optimizer.clone();
    let mut learner = create(session, &spec, &contract, &cfg)?;
    let parent = store.root.parent().ok_or("Missing run parent.")?;
    let stage = tempfile::Builder::new()
        .prefix("")
        .rand_bytes(32)
        .tempdir_in(parent)?;
    let staged = Store {
        root: stage.path().to_owned(),
    };
    let id = staged
        .root
        .file_name()
        .unwrap()
        .to_string_lossy()
        .into_owned();
    let (warm, initial_split) = if let Some(path) = &args.warm_start {
        let digest = files::hash(path)?;
        let metadata = load_weights(&mut learner, path, &digest, &spec)?;
        (
            Some(digest),
            Ledger::initial(
                &staged.data(),
                cfg.training.split_by,
                Some((path, &metadata)),
            )?,
        )
    } else {
        (
            None,
            Ledger::initial(&staged.data(), cfg.training.split_by, None)?,
        )
    };
    let initial = staged.root.join("initial.pt");
    files::stage(&initial, |p| {
        Ok(learner.save_weights(
            Weights::Live,
            p,
            json!({"splitHistory":initial_split,"data":"data"}),
        )?)
    })?;
    for (name, data) in inputs(&cfg)? {
        files::save(&staged.root.join(name), &data)?;
    }
    let run = Run {
        format: FORMAT.into(),
        id,
        settings: cfg,
        spec,
        catalog,
        initial_split,
        versions,
        device: args.runtime.device.clone(),
        opponent_bindings,
        optimizer,
        initial_weights: files::hash(&initial)?,
        warm,
        retrain,
        streams: runner::streams::VERSION.into(),
        targets: runner::record::TARGETS.into(),
    };
    files::save(&staged.root.join("run.json"), &run)?;
    staged.initialize()?;
    if store.root.try_exists()? {
        fs::remove_dir(&store.root)?;
    }
    fs::rename(stage.path(), &store.root)?;
    let _ = stage.keep();
    Ok((run, contract, learner))
}
