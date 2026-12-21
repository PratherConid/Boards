//! Initialize a complete run in a sibling staging directory. The model
//! catalog is derived solely from declarations, never from sampled boards.
use super::{
    cli::Args,
    data::coverage::Catalog,
    files,
    identity::compare,
    runner::{
        self,
        python::{Learner, Session, Weights},
        schedule::Pool,
    },
    settings::Settings,
    store::{Store, Writer},
    Result,
};
use crate::ai::{Contract, ModelSpec};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{
    fs,
    path::{Path, PathBuf},
};

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Run {
    format: String,
    pub id: String,
    pub settings: Settings,
    pub spec: Value,
    pub catalog: Catalog,
    pub warm: bool,
    pub retrain: Vec<PathBuf>,
    streams: String,
    targets: String,
}

pub struct Opened<'a> {
    pub writer: Writer<'a>,
    pub run: Run,
    pub model: ModelSpec,
    pub learner: Learner,
}

pub fn open<'a>(store: &'a Store, args: &Args) -> Result<Opened<'a>> {
    let session = Session::start(&args.runtime.python, &args.runtime.device)?;
    // A new run becomes lockable when its complete initial state is published.
    // On resume acquire the lock before reading any mutable state.
    let writer;
    let (run, model, learner) = if args.resume {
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
        model,
        learner,
    })
}

impl Run {
    pub const FORMAT: &'static str = "boards-run-v10";

    pub fn read(store: &Store, overrides: Option<&Args>) -> Result<Self> {
        let mut saved: Value = files::read(&store.root.join("run.json"))?;
        if let Some(args) = overrides {
            args.apply(saved.get_mut("settings").ok_or("Missing run settings.")?)?;
        }
        Self::parse(saved)
    }

    pub fn parse(saved: Value) -> Result<Self> {
        let run: Self = serde_json::from_value(saved)?;
        if run.format != Self::FORMAT {
            return Err(format!("Expected a {} run.", Self::FORMAT).into());
        }
        Ok(run)
    }

    /// Standalone commands use the same source weights as the trainer.
    pub fn pool(&self, paired: bool) -> Result<Pool> {
        let cfg = &self.settings;
        if let (true, Some(evaluation)) = (paired, &cfg.evaluation) {
            return Ok(Pool::new(evaluation.sources(&cfg.sources)?)?);
        }
        Ok(Pool::new(cfg.sources.iter().cloned())?)
    }

    fn resume(store: &Store, args: &Args, session: Session) -> Result<(Self, ModelSpec, Learner)> {
        let mut run = Self::read(store, Some(args))?;
        let offline = !run.retrain.is_empty();
        args.check_offline(offline)?;
        run.settings.validate(offline)?;
        let model = ModelSpec::read(run.spec.clone())?;
        let learner = create(session, &run.spec, &model.contract, &run.settings)?;
        Ok((run, model, learner))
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

pub fn load_weights(learner: &mut Learner, path: &Path, spec: &Value) -> Result<()> {
    let metadata = learner.read_weights(path)?;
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
    Ok(())
}

fn initialize(
    store: &Store,
    args: &Args,
    mut session: Session,
) -> Result<(Run, ModelSpec, Learner)> {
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
        retrain.push(std::path::absolute(path)?);
    }
    let pool = Pool::new(cfg.sources.iter().cloned())?;
    let (model, sources) = runner::describe_model(
        &pool,
        &cfg.encoder(),
        cfg.grid.as_ref(),
        cfg.game_config_matcher.clone(),
    )?;
    let catalog = Catalog { sources };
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
    let mut spec = json!(model);
    spec["network"] = cfg.network.clone();
    let mut learner = create(session, &spec, &model.contract, &cfg)?;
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
    if let Some(path) = &args.warm_start {
        load_weights(&mut learner, path, &spec)?;
    }
    let initial = staged.root.join("initial.pt");
    files::stage(&initial, |p| {
        Ok(learner.save_weights(Weights::Live, p, json!({}))?)
    })?;
    let run = Run {
        format: Run::FORMAT.into(),
        id,
        settings: cfg,
        spec,
        catalog,
        warm: args.warm_start.is_some(),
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
    Ok((run, model, learner))
}
