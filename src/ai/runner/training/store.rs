//! There is one writer and one commit point. A collection that cannot train
//! still commits its dataset and sampler state, retaining both model numbers.
use super::{files, Result};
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

pub fn candidate(n: usize, extension: &str) -> String {
    format!("{}/candidate.{extension}", iteration_name(n))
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
    pub fn latest(&self, id: &str) -> Result<Option<Commit>> {
        let n = self.store.pointer()?.iteration;
        if n == 0 {
            return Ok(None);
        }
        self.store.iteration(n).read(id).map(Some)
    }

    pub fn publish(
        &mut self,
        id: &str,
        work: &Iteration,
        mut progress: Progress,
        games: usize,
        next_task: usize,
        promoted: Option<bool>,
    ) -> Result<Progress> {
        if work.number != progress.iteration + 1 {
            return Err("Unexpected iteration number.".into());
        }
        progress.iteration = work.number;
        progress.next_task = next_task;
        progress.games = progress
            .games
            .checked_add(games)
            .ok_or("Task index overflow.")?;
        if promoted.is_some() {
            progress.candidate = Some(work.number);
        }
        if promoted == Some(true) {
            progress.incumbent = Some(work.number);
        }
        let commit = Commit {
            progress,
            run: id.into(),
            promoted,
        };
        files::save(&work.folder.join("manifest.json"), &commit)?;
        files::save(
            &self.store.root.join("latest.json"),
            &Pointer {
                iteration: work.number,
            },
        )?;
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
            let stats = path.with_extension("stats");
            if stats.try_exists()? {
                fs::remove_file(stats)?;
            }
            fs::remove_file(path)?;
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
