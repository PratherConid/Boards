//! Initialize a complete run in a sibling staging directory.
use super::{
    checkpoint,
    cli::Args,
    files,
    identity::compare,
    runner::{
        self,
        learner::{Init, Learner, LossConfig, Session},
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
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Run {
    pub id: String,
    pub settings: Settings,
    pub spec: Value,
    pub warm: bool,
    pub retrain: Vec<Import>,
    streams: String,
}

#[derive(Serialize, Deserialize)]
pub struct Import {
    pub path: PathBuf,
    pub iteration: Option<usize>,
}

pub struct Opened<'a> {
    pub writer: Writer<'a>,
    pub run: Run,
    pub model: ModelSpec,
    pub learner: Learner,
    pub pool: Pool,
}

pub fn open<'a>(store: &'a Store, args: &Args) -> Result<Opened<'a>> {
    let session = Session::start(&args.runtime.python, &args.runtime.device)?;
    // Check the learner's visible devices before collecting any uniform games.
    args.runtime
        .validate_visible_devices(session.cuda_devices)?;
    // A new run becomes lockable when its complete initial state is published.
    // On resume acquire the lock before reading any mutable state.
    if !args.resume {
        return initialize(store, args, session);
    }
    let writer = store.writer()?;
    let mut run = Run::read(store, Some(args))?;
    let offline = run.offline();
    args.check_offline(offline)?;
    run.settings.validate(offline)?;
    let model = ModelSpec::read(run.spec.clone())?;
    run.settings.resolve_search_utility(&model.contract.game)?;
    if model.utility != run.settings.utility {
        return Err("Run and model utility settings disagree.".into());
    }
    let pool = run.settings.pool()?;
    runner::check_sources(pool.selfplay_sources(), &model)?;
    runner::check_evaluation_sources(&pool, &model)?;
    let learner = create(session, &run.spec, &model.contract, &run.settings)?;
    Ok(Opened {
        writer,
        run,
        model,
        learner,
        pool,
    })
}

impl Run {
    pub fn read(store: &Store, overrides: Option<&Args>) -> Result<Self> {
        let mut saved: Value = files::read(&store.root.join("run.json"))?;
        if let Some(args) = overrides {
            args.apply(saved.get_mut("settings").ok_or("Missing run settings.")?)?;
        }
        Ok(serde_json::from_value(saved)?)
    }

    pub fn offline(&self) -> bool {
        !self.retrain.is_empty()
    }
}

fn create(session: Session, spec: &Value, contract: &Contract, cfg: &Settings) -> Result<Learner> {
    let heads = cfg.training.heads(contract);
    if !contract.layout.outputs.scores.is_empty()
        && !heads.scalar_score
        && !heads.score_distribution
    {
        return Err("Per-seat scores require a trained prediction. Set training.scorePDF, training.scoreCDF or training.scalarScoreWeight above zero.".into());
    }
    if contract.layout.outputs.margin_bins() > 0
        && cfg.training.score_margin_pdf == 0.
        && cfg.training.score_margin_cdf == 0.
    {
        return Err("Search requires a trained score margin distribution. Set training.scoreMarginPDF or training.scoreMarginCDF above zero.".into());
    }
    Ok(session.create(
        contract,
        &heads,
        Init {
            spec,
            seed: cfg.model_seed,
            optimizer: cfg.training.optimizer,
            learning_rate: cfg.training.learning_rate,
            gradient_clip: cfg.training.gradient_clip,
            weight_decay: cfg.training.weight_decay,
            bias_decay: cfg.training.bias_decay,
            average_decay: cfg.training.average_decay,
            loss: LossConfig {
                policy_log_factor: cfg.training.policy_log_factor,
                policy_weight: cfg.training.policy_weight,
                ownership: cfg.training.ownership,
                value_targets: cfg.training.value_targets,
                separate_value_weights: cfg.training.separate_value_weights,
                scalar_score_weight: cfg.training.scalar_score_weight,
                score_pdf: cfg.training.score_pdf,
                score_cdf: cfg.training.score_cdf,
                score_margin_pdf: cfg.training.score_margin_pdf,
                score_margin_cdf: cfg.training.score_margin_cdf,
                auxiliary_targets: cfg.training.auxiliary_targets.as_ref(),
            },
        },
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
        "utility",
        "network",
        "grid",
    ] {
        compare(&metadata["spec"][name], &spec[name], name)?;
    }
    learner.apply_weights()?;
    Ok(())
}

fn initialize<'a>(store: &'a Store, args: &Args, mut session: Session) -> Result<Opened<'a>> {
    if store.root.try_exists()? && fs::read_dir(&store.root)?.next().is_some() {
        return Err("Choose an empty run directory or use --resume.".into());
    }
    let config = args.config.as_ref().ok_or("Missing configuration.")?;
    let mut cfg = Settings::load(config, args, args.offline())?;
    let mut retrain = vec![];
    for path in &args.retrain {
        if fs::metadata(path)?.len() == 0 {
            return Err(format!("Empty retraining source {}", path.display()).into());
        }
        retrain.push(Import {
            path: std::path::absolute(path)?,
            iteration: None,
        });
    }
    for [path, iteration] in args.retrain_window.as_chunks::<2>().0 {
        let n = iteration
            .to_str()
            .and_then(|s| s.parse::<std::num::NonZeroUsize>().ok())
            .ok_or("--retrain-window needs a run directory and a positive iteration.")?;
        retrain.push(Import {
            path: std::path::absolute(path)?,
            iteration: Some(n.get()),
        });
    }
    let pool = cfg.pool()?;
    let model = runner::describe_model(
        &pool,
        &cfg.encoder(),
        cfg.grid.as_ref(),
        runner::MatcherInput::Declaration(cfg.game_config_matcher.take()),
        &cfg.utility,
    )?;
    cfg.utility = model.utility.clone();
    cfg.resolve_search_utility(&model.contract.game)?;
    cfg.network = session.resolve(
        &cfg.network,
        &model.contract,
        cfg.training.ownership > 0.,
        &cfg.training.heads(&model.contract),
    )?;
    let mut spec = json!(model);
    cfg.game_config_matcher = spec["gameConfigMatcher"].clone();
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
        let initial = staged.root.join(checkpoint::INITIAL);
        files::stage(&initial, |p| Ok(learner.save_weights(p, json!({}))?))?;
    }
    let run = Run {
        id,
        settings: cfg,
        spec,
        warm: args.warm_start.is_some(),
        retrain,
        streams: runner::streams::VERSION.into(),
    };
    files::save(&staged.root.join("run.json"), &run)?;
    staged.initialize(&run)?;
    if store.root.try_exists()? {
        fs::remove_dir(&store.root)?;
    }
    fs::rename(stage.path(), &store.root)?;
    let _ = stage.keep();
    Ok(Opened {
        writer: store.writer()?,
        run,
        model,
        learner,
        pool,
    })
}
