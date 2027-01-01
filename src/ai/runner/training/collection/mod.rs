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
        self,
        encoding::EncoderArgs,
        options::{Output, Tasks},
        plan::SearchPlan,
        service::PlayerSpec,
        Options,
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
        &work.path.with_extension("rejected.json"),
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

impl super::Play<'_> {
    pub(super) fn collect(
        &mut self,
        work: &Iteration,
        records: &mut Records,
        previous: &Progress,
        log: Log,
    ) -> Result<Collection> {
        let run = self.run;
        if run.offline() {
            return retrain::collect(run, work, records, log);
        }
        let cfg = &run.settings;
        let contract = &records.model.contract;
        let teacher = Teacher::select(run, contract, previous);
        let schedule = Assignment::open(
            run,
            work,
            previous.next_task,
            &teacher,
            &self.generator.parked,
        )?;
        let plan = SearchPlan::SelfPlay(schedule.plan.clone());
        let mut intake = Intake::new(&schedule, cfg.seed, previous.games);
        let path = work.partial();
        // A crash between publishing the trajectory and committing the weights
        // leaves a complete file for the uncommitted iteration.
        if work.path.try_exists()? {
            files::rename(&work.path, &path)?;
        }
        let mut file = files::writable(&path)?;
        let mut attempts = Vec::<Value>::new();
        if file.metadata()?.len() > 0 {
            log.line(format_args!("Verifying interrupted self-play records"));
            let indices = match intake.recover(records, &mut file, &self.pool) {
                Ok(indices) => indices,
                Err(error) => return reject(work, &path, intake.games.len(), error),
            };
            if work.stats().try_exists()? {
                attempts = files::read(&work.stats())?;
            } else if !indices.is_empty() {
                attempts.push(json!({"indices":indices, "runtime":null}));
            }
        }
        // An interrupted collection finishes with the scheduled player's
        // settings. New command-line overrides apply to the next assignment.
        let player = &schedule.teacher;
        let model = player.model.as_deref().unwrap_or(runner::lineup::UNIFORM);
        let play = log.self_play(
            schedule.games,
            intake.games.len(),
            model,
            &player.search,
            &plan,
        );
        if intake.games.len() < schedule.games {
            let options = Options {
                pool: self.pool.clone(),
                runtime: self.runtime.clone(),
                run: run.id.clone(),
                seed: cfg.seed,
                split: "train".into(),
                model: match &player.model {
                    Some(label) => PlayerSpec::checkpoint(
                        &self.store.root,
                        label.clone(),
                        player.search.clone(),
                    ),
                    None => PlayerSpec::parse(model, player.search.clone()),
                },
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
                output: Some(Output::Open(file)),
                record_scores: records.heads.temporal_score,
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
            indices.sort_unstable();
            attempts.push(json!({"indices":indices,"runtime":stats}));
            files::save(&work.stats(), &attempts)?;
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
        let missing_stats: usize = attempts
            .iter()
            .filter(|a| a["runtime"].is_null())
            .map(|a| a["indices"].as_array().map_or(0, Vec::len))
            .sum();
        let report = json!({
            "schedule": schedule, "offline":false, "attempts":attempts,
            "verifiedGames":intake.games.len(), "gamesMissingTelemetry":missing_stats
        });
        Ok(Collection {
            games: intake.games,
            next_task,
            report,
        })
    }
}
