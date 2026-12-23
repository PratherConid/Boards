//! The trainer state is the commit point. Only the writer can finish a
//! checkpoint or discard the unpublished tail of the metrics log.
use super::{checkpoint, data::window::Dataset, files, fit, Result, Run};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::{
    fs::File,
    io::{Seek, SeekFrom, Write},
    path::PathBuf,
};

#[derive(Default, Clone, Copy, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Progress {
    pub iteration: usize,
    pub games: usize,
    /// First unused draw ID. Games can finish in a later iteration.
    pub next_task: usize,
    pub candidate: Option<usize>,
    pub incumbent: Option<usize>,
    pub exported: Option<usize>,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct State {
    pub run: String,
    #[serde(flatten)]
    pub progress: Progress,
    pub metrics_bytes: u64,
    pub fit: fit::State,
}

#[derive(Serialize)]
pub struct Report<'a> {
    #[serde(flatten)]
    pub progress: Progress,
    pub collection: Value,
    pub dataset: Dataset,
    pub training: &'a Value,
    pub validation: &'a Value,
    pub workers: usize,
    pub slots: usize,
    pub batch: usize,
    pub promoted: Option<bool>,
    pub matches: Vec<Value>,
}

pub struct Store {
    pub root: PathBuf,
}

/// Paths shared by collection, recovery, export and read-only replay.
pub struct Iteration {
    pub path: PathBuf,
    pub number: usize,
}

impl Iteration {
    pub fn partial(&self) -> PathBuf {
        self.path.with_extension("partial")
    }

    pub fn assignment(&self) -> PathBuf {
        self.path.with_extension("schedule.json")
    }

    pub fn stats(&self) -> PathBuf {
        self.path.with_extension("stats.json")
    }

    fn finish(&self) -> Result<()> {
        for path in [
            self.assignment(),
            self.stats(),
            self.path.with_extension("rejected.json"),
        ] {
            files::remove(&path)?;
        }
        Ok(())
    }
}

impl Store {
    pub fn iteration(&self, number: usize) -> Iteration {
        Iteration {
            path: self.root.join(format!("trajectories/{number:06}.jsonl")),
            number,
        }
    }

    pub fn writer(&self) -> Result<Writer<'_>> {
        if !self.root.join("trainer/state.json").is_file() {
            return Err("No published training run in this directory.".into());
        }
        let lock = files::writable(&self.root.join("trainer/.writer.lock"))?;
        lock.try_lock().map_err(|e| {
            format!(
                "Cannot acquire the training writer lock for {}: {e}",
                self.root.display()
            )
        })?;
        Ok(Writer {
            store: self,
            _lock: lock,
        })
    }

    pub fn initialize(&self, run: &Run) -> Result<()> {
        files::save(
            &self.root.join("trainer/state.json"),
            &State {
                run: run.id.clone(),
                progress: Progress::default(),
                metrics_bytes: 0,
                fit: fit::State::new(&run.settings),
            },
        )
    }

    pub fn state(&self) -> Result<State> {
        files::read(&self.root.join("trainer/state.json"))
    }

    /// Readers use the committed byte count or iteration to exclude an unfinished append.
    pub fn metrics(&self, state: &State) -> Result<File> {
        let path = self.root.join("metrics.jsonl");
        let file = File::open(&path).map_err(|e| format!("Cannot read {}: {e}", path.display()))?;
        if file.metadata()?.len() < state.metrics_bytes {
            return Err("Truncated metrics.jsonl.".into());
        }
        Ok(file)
    }
}

pub struct Writer<'a> {
    store: &'a Store,
    _lock: File,
}

impl Writer<'_> {
    pub fn latest(&self, id: &str) -> Result<State> {
        let state = self.store.state()?;
        if state.run != id {
            return Err("Trainer state does not belong to this run.".into());
        }
        let log = files::writable(&self.store.root.join("metrics.jsonl"))?;
        let size = log.metadata()?.len();
        if size < state.metrics_bytes {
            return Err("Truncated metrics.jsonl.".into());
        }
        if size > state.metrics_bytes {
            log.set_len(state.metrics_bytes)?;
        }
        if state.progress.iteration > 0 {
            self.finish(&state.progress)?;
        }
        Ok(state)
    }

    fn finish(&self, progress: &Progress) -> Result<()> {
        checkpoint::finish(self.store, progress)?;
        self.store.iteration(progress.iteration).finish()
    }

    pub fn publish(&self, state: &mut State, work: &Iteration, report: Report<'_>) -> Result<()> {
        if work.number != state.progress.iteration + 1 || report.progress.iteration != work.number {
            return Err("Unexpected iteration number.".into());
        }
        let partial = work.partial();
        File::options().write(true).open(&partial)?.sync_all()?;
        files::rename(&partial, &work.path)?;
        let mut log = files::writable(&self.store.root.join("metrics.jsonl"))?;
        log.seek(SeekFrom::Start(state.metrics_bytes))?;
        let mut line = serde_json::to_vec(&report)?;
        line.push(b'\n');
        log.write_all(&line)?;
        log.sync_all()?;
        state.metrics_bytes += line.len() as u64;
        state.progress = report.progress;
        files::save(&self.store.root.join("trainer/state.json"), state)?;
        self.finish(&state.progress)
    }
}

#[test]
fn writer_is_exclusive_until_drop() -> Result<()> {
    let folder = tempfile::tempdir_in(env!("CARGO_MANIFEST_DIR"))?;
    let store = Store {
        root: folder.path().to_owned(),
    };
    files::save(
        &store.root.join("trainer/state.json"),
        &serde_json::json!({}),
    )?;
    let writer = store.writer()?;
    assert!(store.writer().is_err());
    drop(writer);
    store.writer()?;
    Ok(())
}
