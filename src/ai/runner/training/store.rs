//! There is one writer and one commit point. A collection that cannot train
//! still commits its dataset and sampler state, retaining both model numbers.
use super::{checkpoint, files, Result};
use serde::{Deserialize, Serialize};
use std::{
    fs::{self, File},
    path::PathBuf,
};

#[derive(Default, Serialize, Deserialize)]
pub struct Progress {
    pub iteration: usize,
    pub games: usize,
    /// First unused draw ID. Games can finish in a later iteration.
    #[serde(rename = "nextTask")]
    pub next_task: usize,
    pub candidate: Option<usize>,
    pub incumbent: Option<usize>,
    /// Most recent permanent export, independent of the self-play teacher.
    pub exported: Option<usize>,
}

pub struct Completion {
    pub games: usize,
    pub next_task: usize,
    pub candidate: Option<usize>,
    pub promoted: Option<bool>,
    pub exported: bool,
}

#[derive(Serialize, Deserialize)]
pub struct Commit {
    #[serde(flatten)]
    pub progress: Progress,
    pub run: String,
    pub promoted: Option<bool>,
}

#[derive(Serialize, Deserialize)]
pub struct Pointer {
    pub iteration: usize,
}

pub struct Store {
    pub root: PathBuf,
}

/// The file handle keeps the writer lock until the training session ends.
pub struct Writer<'a> {
    store: &'a Store,
    _lock: File,
}

fn iteration_name(n: usize) -> String {
    format!("i-{n:06}")
}

impl Store {
    pub fn data(&self) -> PathBuf {
        self.root.join("data")
    }
    pub fn iteration(&self, n: usize) -> Iteration {
        Iteration {
            folder: self.root.join(iteration_name(n)),
            number: n,
        }
    }

    pub fn writer(&self) -> Result<Writer<'_>> {
        if !self.root.join("latest.json").is_file() {
            return Err("No published training run in this directory.".into());
        }
        let path = self.root.join(".writer.lock");
        if path.is_symlink() {
            return Err("The training writer lock cannot be a link.".into());
        }
        let file = File::options()
            .create(true)
            .append(true)
            .read(true)
            .open(path)?;
        file.try_lock().map_err(|e| {
            format!(
                "Cannot acquire the training writer lock for {}: {e}",
                self.root.display()
            )
        })?;
        Ok(Writer {
            store: self,
            _lock: file,
        })
    }

    pub fn initialize(&self) -> Result<()> {
        files::save(&self.root.join("latest.json"), &Pointer { iteration: 0 })
    }

    pub fn pointer(&self) -> Result<Pointer> {
        files::read(&self.root.join("latest.json"))
    }
}

impl Writer<'_> {
    pub fn latest(&self, id: &str) -> Result<Progress> {
        let n = self.store.pointer()?.iteration;
        if n == 0 {
            return Ok(Progress::default());
        }
        let work = self.store.iteration(n);
        let commit = work.read(id)?;
        // Finish cleanup if the process exited just after updating latest.json.
        let previous = if n > 1 {
            self.store.iteration(n - 1).read(id)?.progress
        } else {
            Progress::default()
        };
        checkpoint::retire(self.store, &previous, &commit.progress)?;
        work.retire_attempts()?;
        Ok(commit.progress)
    }

    pub fn publish(
        &mut self,
        id: &str,
        work: &Iteration,
        previous: &Progress,
        done: Completion,
    ) -> Result<Progress> {
        if work.number != previous.iteration + 1 {
            return Err("Unexpected iteration number.".into());
        }
        let mut progress = Progress {
            iteration: work.number,
            games: previous
                .games
                .checked_add(done.games)
                .ok_or("Game count overflow.")?,
            next_task: done.next_task,
            candidate: done.candidate,
            ..*previous
        };
        if done.promoted == Some(true) {
            progress.incumbent = done.candidate;
        }
        if done.exported {
            progress.exported = Some(work.number);
        }
        let commit = Commit {
            progress,
            run: id.into(),
            promoted: done.promoted,
        };
        files::save(&work.folder.join("manifest.json"), &commit)?;
        files::save(
            &self.store.root.join("latest.json"),
            &Pointer {
                iteration: work.number,
            },
        )?;
        checkpoint::retire(self.store, previous, &commit.progress)?;
        work.retire_attempts()?;
        Ok(commit.progress)
    }
}

pub struct Iteration {
    pub folder: PathBuf,
    pub number: usize,
}

impl Iteration {
    pub fn read(&self, id: &str) -> Result<Commit> {
        let commit: Commit = files::read(&self.folder.join("manifest.json"))?;
        if commit.run != id || commit.progress.iteration != self.number {
            return Err(format!("Iteration {} does not belong to this run.", self.number).into());
        }
        Ok(commit)
    }

    pub fn attempts(&self) -> Result<Vec<PathBuf>> {
        let mut files = Vec::new();
        for entry in fs::read_dir(&self.folder)? {
            let path = entry?.path();
            if path
                .file_name()
                .and_then(|s| s.to_str())
                .is_some_and(|s| s.starts_with("selfplay-") && s.ends_with(".partial"))
            {
                files.push(path);
            }
        }
        files.sort();
        Ok(files)
    }

    fn retire_attempts(&self) -> Result<()> {
        for path in self.attempts()? {
            files::remove(&path.with_extension("stats"))?;
            files::remove(&path)?;
        }
        Ok(())
    }
}

#[test]
fn writer_is_exclusive_until_drop() -> Result<()> {
    let folder = tempfile::tempdir_in(env!("CARGO_MANIFEST_DIR"))?;
    let store = Store {
        root: folder.path().to_owned(),
    };
    files::save(&store.root.join("run.json"), &serde_json::json!({}))?;
    store.initialize()?;
    let writer = store.writer()?;
    assert!(store.writer().is_err());
    drop(writer);
    store.writer()?;
    Ok(())
}
