//! Write new weights beside the live weights. The iteration in trainer/state.json
//! decides which staged files have committed. Finalizing a rename is idempotent.
use super::{
    files,
    store::{Iteration, Progress, Store},
    Result,
};
use std::{
    num::NonZeroUsize,
    path::{Path, PathBuf},
};

pub const MODEL: &str = "trainer/model.pt";
pub const OPTIMIZER: &str = "trainer/optimizer.pt";
pub const INITIAL: &str = "trainer/initial.pt";
pub const INCUMBENT: &str = "trainer/incumbent.pt";
pub const OPPONENT: &str = "trainer/incumbent.onnx";

pub fn staged(n: usize, name: &str) -> String {
    format!("trainer/.{n:06}-{name}")
}

impl Progress {
    pub fn teacher(&self, iteration: usize) -> &'static str {
        if Some(iteration) == self.candidate {
            MODEL
        } else {
            INCUMBENT
        }
    }

    pub fn weights(&self) -> Vec<&'static str> {
        let mut paths = vec![];
        if self.candidate.is_some() {
            paths.extend([MODEL, OPTIMIZER]);
        }
        if self.incumbent.is_some() {
            paths.push(OPPONENT);
            if self.incumbent != self.candidate {
                paths.push(INCUMBENT);
            }
        }
        paths
    }
}

impl Store {
    pub fn export_path(&self, n: usize, extension: &str) -> PathBuf {
        self.root.join(format!("models/{n:06}.{extension}"))
    }
}

impl Iteration {
    pub fn keep_model(&self, every: NonZeroUsize, last: usize) -> bool {
        self.number.is_multiple_of(every.get()) || self.number == last
    }

    pub fn export(
        &self,
        store: &Store,
        save: Option<usize>,
        evaluate: bool,
        export_onnx: impl FnOnce(&Path) -> Result<()>,
    ) -> Result<()> {
        let working = store.root.join(staged(self.number, "model.onnx"));
        let archive = store.export_path(self.number, "onnx");
        let weights = store.export_path(self.number, "pt");
        if evaluate {
            export_onnx(&working)?;
        } else if save.is_some() {
            export_onnx(&archive)?;
        }
        if let Some(n) = save {
            let source = if n == self.number {
                store.root.join(staged(n, "model.pt"))
            } else {
                store.root.join(MODEL)
            };
            files::copy(&source, &weights)?;
            if evaluate {
                files::copy(&working, &archive)?;
            }
        } else {
            files::remove(&weights)?;
            files::remove(&archive)?;
        }
        Ok(())
    }
}

pub fn finish(store: &Store, progress: &Progress) -> Result<()> {
    let n = progress.iteration;
    let root = &store.root;
    let model = root.join(staged(n, "model.pt"));
    let optimizer = root.join(staged(n, "optimizer.pt"));
    let portable = root.join(staged(n, "model.onnx"));
    if progress.candidate == Some(n) {
        // An incumbent shares model.pt until a different candidate replaces it.
        let incumbent = root.join(INCUMBENT);
        if progress.incumbent == Some(n) {
            files::remove(&incumbent)?;
            if portable.try_exists()? {
                files::rename(&portable, &root.join(OPPONENT))?;
            }
        } else if progress.incumbent.is_some() && !incumbent.try_exists()? && model.try_exists()? {
            files::rename(&root.join(MODEL), &incumbent)?;
        }
        for (path, name) in [(&model, MODEL), (&optimizer, OPTIMIZER)] {
            if path.try_exists()? {
                files::rename(path, &root.join(name))?;
            }
        }
    }
    // An interrupted fit may have been repeated with a different allowance.
    for path in [model, optimizer, portable] {
        files::remove(&path)?;
    }
    Ok(())
}

#[test]
fn completing_a_committed_checkpoint_is_repeatable() -> Result<()> {
    use std::fs;
    let dir = tempfile::tempdir_in(env!("CARGO_MANIFEST_DIR"))?;
    let store = Store {
        root: dir.path().to_owned(),
    };
    let root = &store.root;
    fs::create_dir(root.join("trainer"))?;
    fs::write(root.join(MODEL), b"one")?;
    fs::write(root.join(OPPONENT), b"one")?;
    fs::write(root.join(OPTIMIZER), b"old")?;
    for (n, promoted) in [(2, 1), (3, 3)] {
        let progress = Progress {
            iteration: n,
            candidate: Some(n),
            incumbent: Some(promoted),
            ..Progress::default()
        };
        for name in ["model.pt", "optimizer.pt", "model.onnx"] {
            fs::write(root.join(staged(n, name)), [n as u8])?;
        }
        finish(&store, &progress)?;
        finish(&store, &progress)?;
        assert_eq!(fs::read(root.join(MODEL))?, [n as u8]);
        assert_eq!(fs::read(root.join(OPTIMIZER))?, [n as u8]);
        if n == 2 {
            assert_eq!(fs::read(root.join(INCUMBENT))?, b"one");
            assert_eq!(fs::read(root.join(OPPONENT))?, b"one");
        } else {
            assert!(!root.join(INCUMBENT).exists());
            assert_eq!(fs::read(root.join(OPPONENT))?, [n as u8]);
        }
    }
    Ok(())
}
