//! Read-only inventory of the files belonging to committed iterations.
//! The replay command is responsible for verifying the games themselves.
use super::{
    data::{self, window::Snapshot},
    files::{self, Blob},
    run::Run,
    store::Store,
    Result,
};
use serde_json::{json, Value};
use std::path::Path;

fn require(path: &Path) -> Result<()> {
    let info = path
        .metadata()
        .map_err(|e| format!("Cannot read {}: {e}", path.display()))?;
    if !info.is_file() || info.len() == 0 {
        return Err(format!("Missing or empty file: {}", path.display()).into());
    }
    Ok(())
}

pub fn audit(store: &Store) -> Result<Value> {
    let pointer = store.pointer()?;
    let run = Run::read(store, None)?;
    require(&store.root.join("initial.pt"))?;
    let (mut games, mut features, mut matches) = (0usize, 0usize, 0usize);
    let data = store.data();
    for i in 1..=pointer.iteration {
        let work = store.iteration(i);
        let commit = work.read(&run.id)?;
        let snapshot: Snapshot = files::read(&work.folder.join("dataset.json"))?;
        if snapshot.format != data::FORMAT {
            return Err(format!("Unexpected dataset format at iteration {i}.").into());
        }
        if run.retrain.is_empty() {
            require(&work.folder.join("collection.json"))?;
        }
        for file in ["metrics.json", "state.json", "state.pt"] {
            require(&work.folder.join(file))?;
        }
        for game in snapshot.fresh {
            require(&Blob::Game.path(&data, game.id))?;
            games += 1;
            if game.feature_bytes > 0 {
                require(&Blob::Features.path(&data, game.id))?;
                features += 1;
            }
        }
        if commit.promoted.is_some() {
            for file in ["candidate.pt", "candidate.onnx"] {
                require(&work.folder.join(file))?;
            }
            let reports: Vec<Value> = files::read(&work.folder.join("matches.json"))?;
            for report in reports {
                let name = report["path"].as_str().ok_or("Missing match path.")?;
                if Path::new(name).file_name() != Some(name.as_ref()) {
                    return Err("Invalid match path.".into());
                }
                require(&work.folder.join(name))?;
                matches += 1;
            }
        }
    }
    Ok(json!({"iterations":pointer.iteration,"games":games,"features":features,"matches":matches}))
}
