//! Inventory committed iterations without decoding games. Replay performs
//! the more expensive verification of the contents of a trajectory.
use super::{checkpoint, run::Run, store::Store, Result};
use serde_json::{json, Value};
use std::{
    io::{BufRead, BufReader, Read},
    path::Path,
};

fn require(path: &Path) -> Result<u64> {
    let info = path
        .metadata()
        .map_err(|e| format!("Cannot read {}: {e}", path.display()))?;
    if !info.is_file() || info.len() == 0 {
        return Err(format!("Missing or empty file: {}", path.display()).into());
    }
    Ok(info.len())
}

pub fn audit(store: &Store) -> Result<Value> {
    let state = store.state()?;
    let run = Run::read(store, None)?;
    if state.run != run.id {
        return Err("Trainer state does not belong to this run.".into());
    }
    if run.warm {
        require(&store.root.join(checkpoint::INITIAL))?;
    }
    for file in state.progress.weights() {
        require(&store.root.join(file))?;
    }
    let (mut games, mut iterations, mut matches, mut exports) = (0usize, 0usize, 0usize, 0usize);
    let log = BufReader::new(store.metrics(&state)?.take(state.metrics_bytes));
    for line in log.split(b'\n') {
        let report: Value = serde_json::from_slice(&line?)?;
        iterations += 1;
        let summary = &report["dataset"]["summary"];
        let path = store.iteration(iterations).path;
        if summary["bytes"] != require(&path)? {
            return Err(format!("Unexpected trajectory size: {}", path.display()).into());
        }
        games += report["dataset"]["rows"]
            .as_array()
            .ok_or("Missing trajectory index.")?
            .len();
        if report["iteration"] != iterations || report["games"] != games {
            return Err("Unexpected iteration or game count in metrics.jsonl.".into());
        }
        if report["exported"] == iterations {
            for extension in ["pt", "onnx"] {
                require(&store.export_path(iterations, extension))?;
            }
            exports += 1;
        }
        for item in report["matches"]
            .as_array()
            .ok_or("Missing match report.")?
        {
            let name = item["path"].as_str().ok_or("Missing match path.")?;
            if Path::new(name).file_name() != Some(name.as_ref()) {
                return Err("Invalid match path.".into());
            }
            require(&store.root.join("matches").join(name))?;
            matches += 1;
        }
    }
    if iterations != state.progress.iteration || games != state.progress.games {
        return Err("Incomplete metrics.jsonl.".into());
    }
    Ok(json!({"iterations":iterations,"games":games,"matches":matches,"exports":exports}))
}
