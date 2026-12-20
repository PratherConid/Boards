//! Reproducibility checks bind a run to its source, worker environment and
//! external model files. Git revision is informational (the tree may be dirty).
use super::{
    files,
    runner::{python::Session, service::PlayerSpec},
    settings::Settings,
    Result,
};
use serde_json::{json, Value};
use std::{collections::BTreeMap, fs, path::Path, process::Command};

pub type Bindings = BTreeMap<String, Option<String>>;

pub fn opponents(settings: &Settings) -> Result<Bindings> {
    let mut bindings = Bindings::new();
    if let Some(evaluation) = &settings.evaluation {
        for name in evaluation.opponents.keys() {
            let digest = match PlayerSpec::parse(name) {
                PlayerSpec::Named(_) => None,
                PlayerSpec::Network { path, .. } => Some(files::hash(&path)?),
            };
            bindings.insert(name.clone(), digest);
        }
    }
    Ok(bindings)
}

fn sources(
    root: &Path,
    dir: &Path,
    ext: &str,
    hashes: &mut BTreeMap<String, String>,
) -> Result<()> {
    for e in fs::read_dir(dir)? {
        let entry = e?;
        let path = entry.path();
        if entry.file_type()?.is_dir() {
            sources(root, &path, ext, hashes)?;
        } else if path.extension().is_some_and(|s| s == ext)
            && !entry.file_name().to_string_lossy().starts_with("test_")
        {
            let key = path
                .strip_prefix(root)?
                .to_string_lossy()
                .replace('\\', "/");
            hashes.insert(key, files::hash(&path)?);
        }
    }
    Ok(())
}

pub fn versions(session: &Session) -> Result<Value> {
    let root = Path::new(env!("CARGO_MANIFEST_DIR"));
    let mut hashes = BTreeMap::new();
    for name in [
        "Cargo.toml",
        "Cargo.lock",
        "src/ai/selfplay/defaults.json",
        "src/ai/tensors.json",
    ] {
        hashes.insert(name.to_owned(), files::hash(&root.join(name))?);
    }
    for (dir, ext) in [
        ("src", "rs"),
        ("public/chess_moves", "dl"),
        ("public/fonts/cleg", "ttf"),
        ("training", "py"),
    ] {
        sources(root, &root.join(dir), ext, &mut hashes)?;
    }
    let mut versions = session.versions.clone();
    versions["runner"] = json!(files::hash(&std::env::current_exe()?)?);
    versions["sources"] = json!(files::digest(&serde_json::to_vec(&hashes)?));
    if let Ok(output) = Command::new("git")
        .args(["rev-parse", "HEAD"])
        .current_dir(root)
        .output()
    {
        versions["commit"] = json!(String::from_utf8_lossy(&output.stdout).trim());
    }
    Ok(versions)
}

pub fn compare(a: &Value, b: &Value, field: &str) -> Result<()> {
    if a == b {
        return Ok(());
    }
    match (a, b) {
        (Value::Object(left), Value::Object(right)) => {
            for key in left
                .keys()
                .chain(right.keys().filter(|k| !left.contains_key(*k)))
            {
                let path = format!("{field}.{key}");
                let (Some(x), Some(y)) = (left.get(key), right.get(key)) else {
                    return Err(format!("Field changed at {path}.").into());
                };
                compare(x, y, &path)?;
            }
        }
        (Value::Array(left), Value::Array(right)) if left.len() == right.len() => {
            for (i, (x, y)) in left.iter().zip(right).enumerate() {
                compare(x, y, &format!("{field}[{i}]"))?;
            }
        }
        _ => return Err(format!("Mismatch at {field}. Saved {a}, requested {b}.").into()),
    }
    Ok(())
}
