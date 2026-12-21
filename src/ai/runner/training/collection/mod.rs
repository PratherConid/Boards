//! Complete lines from interrupted attempts are verified under the saved
//! teacher and plan. Missing indices go back through the same native runner.
mod assignment;
mod retrain;
mod teacher;

use super::{
    data::{self, Game, Records, TaskKey},
    files,
    run::Run,
    runner::{
        self, encoding::EncoderArgs, options::Tasks, plan::SearchPlan, record::Record,
        runtime::Runtime, schedule::Pool, Options,
    },
    store::{Iteration, Progress, Store},
    Result,
};
use serde_json::{json, Value};
use std::{
    collections::BTreeMap,
    fs::File,
    io::{BufRead, BufReader},
    ops::Range,
    path::Path,
};
use teacher::Teacher;

type Index = BTreeMap<TaskKey, Game>;

pub struct Collection {
    pub games: Vec<Game>,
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

struct Schedule<'a> {
    run: &'a Run,
    tasks: Range<usize>,
    plan: SearchPlan,
    teacher: &'a Teacher,
}

impl Schedule<'_> {
    fn accept(
        &self,
        records: &mut Records,
        index: &mut Index,
        r: Record,
        raw: &[u8],
    ) -> Result<usize> {
        let cfg = &self.run.settings;
        let contract = &records.model.contract;
        if r.run != self.run.id
            || r.split != "train"
            || !self.tasks.contains(&r.index)
            || r.seed.value() != cfg.seed
        {
            return Err(format!("Wrong scheduled task {}.", r.index).into());
        }
        if r.plan != self.plan
            || r.encoder.as_deref() != Some(&contract.encoder)
            || r.encoder_options != contract.encoder_options
        {
            return Err(format!("Task {} changed search plan or learner.", r.index).into());
        }
        let id = r.index;
        let key = (r.run.clone(), r.split.clone(), id);
        if index.contains_key(&key) {
            return Err(format!("Duplicate scheduled game {key:?}.").into());
        }
        index.insert(
            key,
            records.verify(id, r, raw, Some(&self.teacher.binding), None)?,
        );
        Ok(id)
    }

    fn recover(
        &self,
        records: &mut Records,
        index: &mut Index,
        path: &Path,
        pool: &Pool,
    ) -> Result<Vec<usize>> {
        let mut stream = BufReader::new(File::open(path)?);
        let mut raw = vec![];
        let mut indices = vec![];
        loop {
            raw.clear();
            if stream.read_until(b'\n', &mut raw)? == 0 {
                break;
            }
            if !raw.ends_with(b"\n") {
                break;
            }
            let r: Record = serde_json::from_slice(&raw)?;
            runner::regenerate::check(pool, &r)?;
            indices.push(self.accept(records, index, r, &raw)?);
        }
        indices.sort_unstable();
        Ok(indices)
    }

    fn missing(&self, index: &Index) -> Option<Tasks> {
        if index.is_empty() {
            return Some(Tasks::Range(self.tasks.clone()));
        }
        let mut seen = index.keys().map(|key| key.2).peekable();
        let missing = self
            .tasks
            .clone()
            .filter(|i| seen.next_if_eq(i).is_none())
            .collect::<Vec<_>>();
        (!missing.is_empty()).then_some(Tasks::Selected(missing))
    }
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

pub fn collect(
    run: &Run,
    store: &Store,
    work: &Iteration,
    records: &mut Records,
    previous: &Progress,
    runtime: &Runtime,
) -> Result<Collection> {
    let cfg = &run.settings;
    let contract = &records.model.contract;
    let search = &cfg.search;
    let offline = !run.retrain.is_empty();
    let mut index = Index::new();
    let mut attempts = vec![];
    let mut report = json!({"offline":offline});
    let mut missing_stats = 0;
    if !offline {
        let teacher = Teacher::select(run, contract, store, previous);
        let schedule = Schedule::open(run, work, previous.games, &teacher)?;
        println!(
            "Iteration {}   games {}   teacher {}",
            work.number,
            schedule.tasks.len(),
            teacher
                .binding
                .model
                .as_deref()
                .unwrap_or(runner::lineup::UNIFORM)
        );
        let pool = run.pool(schedule.plan.paired())?;
        let partials = work.attempts()?;
        for path in &partials {
            match schedule.recover(records, &mut index, path, &pool) {
                Ok(indices) if !indices.is_empty() => {
                    let entry = attempt(path, indices)?;
                    if entry["runtime"].is_null() {
                        missing_stats += entry["indices"].as_array().unwrap().len();
                    }
                    attempts.push(entry);
                }
                Ok(_) => (),
                Err(error) => return reject(work, path, index.len(), error),
            }
        }
        if let Some(missing) = schedule.missing(&index) {
            let path = work
                .folder
                .join(format!("selfplay-{:05}.partial", partials.len()));
            let options = Options {
                pool,
                runtime: runtime.clone(),
                run: run.id.clone(),
                seed: cfg.seed,
                split: "train".into(),
                model: teacher.player.clone(),
                against: None,
                branch: None,
                tasks: missing,
                plan: schedule.plan,
                utility: cfg.utility.clone(),
                max_events: search.max_events,
                output: Some(path.clone()),
                grid: contract.grid.clone(),
                encoder: EncoderArgs::new(
                    contract.encoder.clone(),
                    contract.encoder_options.clone(),
                ),
            };
            let mut indices = vec![];
            let stats = runner::generate_into(options, |game, raw| {
                match schedule.accept(records, &mut index, game, raw) {
                    Ok(id) => indices.push(id),
                    Err(error) => {
                        return reject(work, &path, index.len(), error).map_err(|e| e.to_string())
                    }
                }
                Ok(())
            })?;
            files::save(&path.with_extension("stats"), &stats)?;
            indices.sort_unstable();
            attempts.push(attempt(&path, indices)?);
        }
        if index.len() != schedule.tasks.len() {
            return Err("Incomplete scheduled iteration.".into());
        }
    } else {
        println!("Iteration {}   offline replay", work.number);
        let mut reports = vec![];
        for input in &run.retrain {
            match retrain::read(input, &mut index, records) {
                Ok(item) => reports.push(item),
                Err(error) => return reject(work, input, index.len(), error),
            }
        }
        report["imports"] = Value::Array(reports);
        report["learnerEncoder"] = json!(contract.encoder);
    }
    report["attempts"] = Value::Array(attempts);
    report["verifiedGames"] = json!(index.len());
    report["gamesMissingTelemetry"] = json!(missing_stats);
    Ok(Collection {
        games: index.into_values().collect(),
        report,
    })
}
