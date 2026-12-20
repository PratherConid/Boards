//! There is one writer and one commit point. A collection that cannot train
//! still commits its dataset and sampler state, retaining both model pointers.
use super::{files, Result};
use serde::{Deserialize, Serialize};
use std::{
    collections::BTreeMap,
    fs::{self, File},
    path::PathBuf,
};

#[derive(Clone, Serialize, Deserialize)]
pub struct Candidate {
    pub iteration: usize,
    pub weights: String,
    pub onnx: String,
}

#[derive(Default, Serialize, Deserialize)]
pub struct Progress {
    pub iteration: usize,
    pub candidate: Option<Candidate>,
    pub incumbent: Option<Candidate>,
}

#[derive(Serialize, Deserialize)]
pub struct Commit {
    #[serde(flatten)]
    pub progress: Progress,
    pub run: String,
    pub files: BTreeMap<String, String>,
    pub trained: bool,
    pub promoted: Option<bool>,
    pub parent: Option<String>,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Pointer {
    pub iteration: usize,
    pub run_digest: String,
    pub manifest: Option<String>,
}

pub struct Store {
    pub root: PathBuf,
}

/// Publication requires the live OS lock and the pointer it was opened on.
pub struct Writer<'a> {
    store: &'a Store,
    _lock: File,
    pointer: Pointer,
}

impl Store {
    pub fn data(&self) -> PathBuf {
        self.root.join("data")
    }
    pub fn iteration(&self, n: usize) -> Iteration {
        Iteration {
            folder: self.root.join(format!("i-{n:06}")),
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
            pointer: self.pointer()?,
        })
    }

    pub fn initialize(&self) -> Result<()> {
        let pointer = Pointer {
            iteration: 0,
            run_digest: files::hash(&self.root.join("run.json"))?,
            manifest: None,
        };
        files::save(&self.root.join("latest.json"), &pointer)
    }

    pub fn pointer(&self) -> Result<Pointer> {
        let pointer: Pointer = files::read(&self.root.join("latest.json"))?;
        files::verify(
            &self.root.join("run.json"),
            &pointer.run_digest,
            "run manifest",
        )?;
        if pointer.iteration == 0 && pointer.manifest.is_some() {
            return Err("Unexpected initial iteration pointer.".into());
        }
        Ok(pointer)
    }

    pub fn candidate(&self, model: &Candidate, portable: bool) -> Result<PathBuf> {
        let folder = self.iteration(model.iteration).folder;
        let (path, digest) = if portable {
            (folder.join("candidate.onnx"), &model.onnx)
        } else {
            (folder.join("candidate.pt"), &model.weights)
        };
        files::verify(&path, digest, "candidate")?;
        Ok(path)
    }
}

impl Writer<'_> {
    pub fn latest(&self, id: &str) -> Result<Option<Commit>> {
        if self.pointer.iteration == 0 {
            return Ok(None);
        }
        self.store
            .iteration(self.pointer.iteration)
            .verify(id, self.pointer.manifest.as_deref())
            .map(Some)
    }

    pub fn publish(
        &mut self,
        id: &str,
        work: &Iteration,
        previous: Progress,
        promoted: Option<bool>,
    ) -> Result<Progress> {
        let current = self.store.pointer()?;
        let pointer = &mut self.pointer;
        if current.manifest != pointer.manifest
            || current.run_digest != pointer.run_digest
            || current.iteration != previous.iteration
            || work.number != previous.iteration + 1
        {
            return Err("The run advanced during this iteration.".into());
        }
        let trained = promoted.is_some();
        let mut files = BTreeMap::new();
        for name in required(trained) {
            files.insert(name.to_owned(), files::hash(&work.folder.join(name))?);
        }
        let candidate = if trained {
            Some(Candidate {
                iteration: work.number,
                weights: files["candidate.pt"].clone(),
                onnx: files["candidate.onnx"].clone(),
            })
        } else {
            previous.candidate
        };
        let incumbent = if promoted == Some(true) {
            candidate.clone()
        } else {
            previous.incumbent
        };
        let commit = Commit {
            progress: Progress {
                iteration: work.number,
                candidate,
                incumbent,
            },
            run: id.into(),
            files,
            trained,
            promoted,
            parent: current.manifest,
        };
        let manifest = work.folder.join("manifest.json");
        files::save(&manifest, &commit)?;
        pointer.iteration = work.number;
        pointer.manifest = Some(files::hash(&manifest)?);
        files::save(&self.store.root.join("latest.json"), pointer)?;
        work.retire_attempts()?;
        Ok(commit.progress)
    }
}

fn required(trained: bool) -> impl Iterator<Item = &'static str> {
    let checkpoint = [
        "collection.json",
        "dataset.json",
        "metrics.json",
        "state.json",
        "state.pt",
    ];
    let candidate = ["candidate.pt", "candidate.onnx", "matches.json"];
    checkpoint
        .into_iter()
        .chain(trained.then_some(candidate).into_iter().flatten())
}

pub struct Iteration {
    pub folder: PathBuf,
    pub number: usize,
}

impl Iteration {
    pub fn verify(&self, id: &str, expected: Option<&str>) -> Result<Commit> {
        let digest = expected.ok_or("Missing manifest digest.")?;
        let data = files::checked(&self.folder.join("manifest.json"), digest)?;
        let commit: Commit = serde_json::from_slice(&data)?;
        if commit.run != id
            || commit.progress.iteration != self.number
            || commit.trained != commit.promoted.is_some()
        {
            return Err(format!("Iteration {} does not belong to this run.", self.number).into());
        }
        for name in required(commit.trained) {
            let key = commit
                .files
                .get(name)
                .ok_or_else(|| format!("Missing hash for {name}"))?;
            files::verify(
                &self.folder.join(name),
                key,
                &format!("iteration {}", self.number),
            )?;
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
