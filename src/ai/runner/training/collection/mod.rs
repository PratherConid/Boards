//! Training keeps the search pool alive between collections. On restart we
//! recover complete lines under the saved teacher and replace lost live games.
mod assignment;
mod intake;
mod retrain;
mod teacher;

use super::{
    data::{Game, Records},
    files,
    logging::Log,
    run::Run,
    runner::{
        self, driver::Driver, encoding::EncoderArgs, options::Tasks, plan::SearchPlan,
        runtime::Runtime, Options,
    },
    store::{Iteration, Progress, Store},
    Result,
};
use assignment::Assignment;
use intake::Intake;
use serde_json::{json, Value};
use std::path::Path;
use teacher::Teacher;

pub struct Collection {
    pub games: Vec<Game>,
    pub next_task: usize,
    pub report: Value,
}

fn reject<T>(
    work: &Iteration,
    path: &Path,
    accepted: usize,
    error: Box<dyn std::error::Error>,
) -> Result<T> {
    files::save(
        &work.folder.join("rejected.json"),
        &json!({
            "path":path,"accepted":accepted,"error":error.to_string(),"rejected":1,
        }),
    )?;
    Err(format!(
        "Rejected {} after {accepted} verified games: {error}",
        path.display()
    )
    .into())
}

fn attempt(path: &Path, indices: Vec<usize>) -> Result<Value> {
    let stats = path.with_extension("stats");
    let mut runtime = if stats.try_exists()? {
        files::read(&stats)?
    } else {
        Value::Null
    };
    if runtime["games"] != indices.len() {
        runtime = Value::Null;
    }
    Ok(
        json!({"name":path.file_name().unwrap().to_string_lossy(),"indices":indices,"runtime":runtime}),
    )
}

pub struct Collector<'a> {
    run: &'a Run,
    store: &'a Store,
    runtime: &'a Runtime,
    generator: Driver,
}

impl<'a> Collector<'a> {
    pub fn new(run: &'a Run, store: &'a Store, runtime: &'a Runtime) -> Self {
        Self {
            run,
            store,
            runtime,
            generator: Driver::default(),
        }
    }

    pub fn collect(
        &mut self,
        work: &Iteration,
        records: &mut Records,
        previous: &Progress,
        log: Log,
    ) -> Result<Collection> {
        let run = self.run;
        if !run.retrain.is_empty() {
            return retrain::collect(run, work, records, log);
        }
        let cfg = &run.settings;
        let contract = &records.model.contract;
        let teacher = Teacher::select(run, contract, self.store, previous);
        let schedule = Assignment::open(
            run,
            work,
            previous.next_task,
            &teacher,
            &self.generator.parked,
        )?;
        let plan = SearchPlan::SelfPlay(schedule.plan);
        let mut intake = Intake::new(&schedule, cfg.seed, previous.games);
        let mut attempts = vec![];
        let mut missing_stats = 0;
        let pool = run.pool(false)?;
        let partials = work.attempts()?;
        if !partials.is_empty() {
            log.line(format_args!("Verifying interrupted self-play records"));
        }
        for path in &partials {
            match intake.recover(records, path, &pool) {
                Ok(indices) if !indices.is_empty() => {
                    let entry = attempt(path, indices)?;
                    if entry["runtime"].is_null() {
                        missing_stats += entry["indices"].as_array().unwrap().len();
                    }
                    attempts.push(entry);
                }
                Ok(_) => (),
                Err(error) => return reject(work, path, intake.games.len(), error),
            }
        }
        let model = teacher
            .binding
            .model
            .as_deref()
            .unwrap_or(runner::lineup::UNIFORM);
        let play = log.self_play(schedule.games, intake.games.len(), model, plan);
        if intake.games.len() < schedule.games {
            let path = work
                .folder
                .join(format!("selfplay-{:05}.partial", partials.len()));
            let options = Options {
                pool,
                runtime: self.runtime.clone(),
                run: run.id.clone(),
                seed: cfg.seed,
                split: "train".into(),
                model: teacher.player.clone(),
                against: None,
                branch: None,
                tasks: Tasks::Training {
                    target: schedule.games - intake.games.len(),
                    first: schedule.start_index,
                    recovered: intake.seen.clone(),
                },
                plan,
                utility: cfg.utility.clone(),
                max_events: cfg.search.max_events,
                output: Some(path.clone()),
                grid: contract.grid.clone(),
                encoder: EncoderArgs::new(
                    contract.encoder.clone(),
                    contract.encoder_options.clone(),
                ),
            };
            let mut indices = vec![];
            let stats = self.generator.generate(
                options,
                log.heartbeat(&|n| play.idle(n)),
                |game, raw| {
                    let details = play.result(&game);
                    match intake.accept(records, game, raw) {
                        Ok(verified) => {
                            indices.push(verified.key.2);
                            play.game(indices.len(), verified, &details);
                        }
                        Err(error) => {
                            return reject(work, &path, intake.games.len(), error)
                                .map_err(|e| e.to_string())
                        }
                    }
                    Ok(())
                },
            )?;
            play.finish(indices.len(), &stats);
            files::save(&path.with_extension("stats"), &stats)?;
            indices.sort_unstable();
            attempts.push(attempt(&path, indices)?);
        }
        if intake.games.len() < schedule.games {
            return Err("Incomplete scheduled iteration.".into());
        }

        let last = intake
            .seen
            .last()
            .max(self.generator.parked.keys().next_back());
        let next_task = match last {
            Some(id) => schedule
                .start_index
                .max(id.checked_add(1).ok_or("Task index overflow.")?),
            None => schedule.start_index,
        };
        let report = json!({
            "offline":false, "attempts":attempts,
            "verifiedGames":intake.games.len(), "gamesMissingTelemetry":missing_stats
        });
        Ok(Collection {
            games: intake.games,
            next_task,
            report,
        })
    }
}
