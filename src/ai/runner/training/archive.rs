//! Read-only archive verification. No Python, model loading, or replay.
use super::{
    data::{splits::Ledger, window::Snapshot},
    files::{self, Blob},
    run::Run,
    store::Store,
    Result,
};
use serde_json::{json, Value};
use std::path::Path;

pub fn audit(store: &Store) -> Result<Value> {
    let pointer = store.pointer()?;
    let run = Run::read(store)?;
    files::verify(
        &store.root.join("initial.pt"),
        &run.initial_weights,
        "initial weights",
    )?;
    let mut head = pointer.manifest;
    let mut history = run.initial_split;
    let (mut games, mut features, mut matches) = (0usize, 0usize, 0usize);
    let data = store.data();
    for i in (1..=pointer.iteration).rev() {
        let work = store.iteration(i);
        let commit = work.verify(&run.id, head.as_deref())?;
        head = commit.parent;
        let snapshot: Snapshot = files::read(&work.folder.join("dataset.json"))?;
        if i == pointer.iteration {
            history = snapshot.split_history;
        }
        for game in snapshot.fresh {
            files::verify(
                &Blob::Game.path(&data, &game.raw)?,
                &game.raw,
                "raw game (restore from a backup)",
            )?;
            games += 1;
            if let Some(key) = game.features {
                files::verify(
                    &Blob::Features.path(&data, &key)?,
                    &key,
                    "derived features (rebuild from raw game)",
                )?;
                features += 1;
            }
        }
        if commit.trained {
            let reports: Vec<Value> = files::read(&work.folder.join("matches.json"))?;
            for report in reports {
                let name = report["path"].as_str().ok_or("Missing match path.")?;
                if Path::new(name).file_name() != Some(name.as_ref()) {
                    return Err("Invalid match path.".into());
                }
                let hash = report["records"].as_str().ok_or("Missing match digest.")?;
                files::verify(&work.folder.join(name), hash, "match records")?;
                matches += 1;
            }
        }
    }
    if head.is_some() {
        return Err("Unexpected parent of the first iteration.".into());
    }
    let groups = Ledger::read(&data, history)?.len();
    Ok(
        json!({"iterations":pointer.iteration,"games":games,"features":features,"matches":matches,"groups":groups}),
    )
}
