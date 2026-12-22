//! The trainer owns one resumable state. Numbered paths let the old state
//! stay usable until latest.json commits its replacement. Only scheduled
//! exports belong to the permanent iteration directories.
use super::{
    files,
    store::{Iteration, Progress, Store},
    Result,
};
use std::{collections::BTreeSet, num::NonZeroUsize, path::Path};

pub fn sampler(n: usize) -> String {
    format!("trainer/state-{n:06}.json")
}

pub fn optimizer(n: usize) -> String {
    format!("trainer/optimizer-{n:06}.pt")
}

pub fn model(n: usize) -> String {
    format!("trainer/model-{n:06}.pt")
}

pub fn portable(n: usize) -> String {
    format!("trainer/model-{n:06}.onnx")
}

impl Progress {
    /// A collection with no update advances the sampler independently of
    /// the trained model. A promoted opponent can outlive either of them.
    pub fn trainer_files(&self) -> BTreeSet<String> {
        let mut paths = BTreeSet::new();
        if self.iteration > 0 {
            paths.insert(sampler(self.iteration));
        }
        if let Some(n) = self.candidate {
            paths.extend([model(n), optimizer(n)]);
        }
        if let Some(n) = self.incumbent {
            paths.extend([model(n), portable(n)]);
        }
        paths
    }
}

impl Iteration {
    pub fn keep_model(&self, every: NonZeroUsize, last: usize) -> bool {
        self.number.is_multiple_of(every.get()) || self.number == last
    }

    /// A promotion match needs an ONNX model even between exports. When
    /// both are due, preserve the exact model the match will evaluate.
    pub fn export(
        &self,
        store: &Store,
        save: Option<usize>,
        evaluate: bool,
        export_onnx: impl FnOnce(&Path) -> Result<()>,
    ) -> Result<()> {
        let working = store.root.join(portable(self.number));
        let archive = self.folder.join("candidate.onnx");
        let weights = self.folder.join("candidate.pt");
        if evaluate {
            export_onnx(&working)?;
        } else if save.is_some() {
            export_onnx(&archive)?;
        }
        if let Some(n) = save {
            files::copy(&store.root.join(model(n)), &weights)?;
            if evaluate {
                files::copy(&working, &archive)?;
            }
        } else {
            // An interrupted iteration may have staged a final export
            // before a resumed invocation extended the run.
            files::remove(&weights)?;
            files::remove(&archive)?;
        }
        Ok(())
    }
}

/// Only ever retire named working files, never a historical export.
pub fn retire(store: &Store, previous: &Progress, current: &Progress) -> Result<()> {
    let mut staged = previous.trainer_files();
    let n = current.iteration;
    staged.extend([model(n), optimizer(n), portable(n)]);
    for name in staged.difference(&current.trainer_files()) {
        files::remove(&store.root.join(name))?;
    }
    Ok(())
}
