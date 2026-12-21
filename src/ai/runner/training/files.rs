//! Publish a complete file by a same-directory rename. Writes, including
//! temporary files, only use parents resolved inside the checkout.
use super::Result;
use serde::{de::DeserializeOwned, Serialize};
use std::{
    fs::{self, File},
    io::Write,
    path::{Path, PathBuf},
};

pub fn read<T: DeserializeOwned>(path: &Path) -> Result<T> {
    let data = fs::read(path).map_err(|e| format!("Cannot read {}: {e}", path.display()))?;
    Ok(serde_json::from_slice(&data)
        .map_err(|e| format!("Invalid JSON in {}: {e}", path.display()))?)
}

pub fn directory(path: &Path) -> Result<PathBuf> {
    let path = std::path::absolute(path)?;
    let mut ancestor = path.as_path();
    let mut suffix = vec![];
    while !ancestor.try_exists()? {
        suffix.push(ancestor.file_name().ok_or("Invalid run path.")?);
        ancestor = ancestor.parent().ok_or("Missing run parent.")?;
    }
    let mut inside = super::runner::output_directory(ancestor)?;
    for name in suffix.into_iter().rev() {
        inside.push(name);
        fs::create_dir(&inside)?;
    }
    Ok(inside)
}

pub fn stage(path: &Path, write: impl FnOnce(&Path) -> Result<()>) -> Result<()> {
    let parent = directory(path.parent().ok_or("Missing output parent.")?)?;
    // Close the creator's handle before ONNX Runtime reopens the export on Windows.
    let tmp = tempfile::NamedTempFile::new_in(parent)?.into_temp_path();
    write(&tmp)?;
    File::options().write(true).open(&tmp)?.sync_all()?;
    tmp.persist(path)?;
    Ok(())
}

fn write(path: &Path, data: &[u8]) -> Result<()> {
    stage(path, |tmp| Ok(File::create(tmp)?.write_all(data)?))
}

pub fn save(path: &Path, data: &impl Serialize) -> Result<()> {
    let mut bytes = serde_json::to_vec(data)?;
    bytes.push(b'\n');
    write(path, &bytes)
}

/// Raw games and derived features share the same run-local game number.
#[derive(Clone, Copy)]
pub enum Blob {
    Game,
    Features,
}

impl Blob {
    pub fn path(self, data: &Path, id: usize) -> PathBuf {
        let (dir, ext) = match self {
            Self::Game => ("games", "jsonl"),
            Self::Features => ("features", "msgpack"),
        };
        data.join(dir).join(format!("{id}.{ext}"))
    }

    pub fn read(self, data: &Path, id: usize) -> Result<Vec<u8>> {
        let path = self.path(data, id);
        Ok(fs::read(&path).map_err(|e| format!("Cannot read {}: {e}", path.display()))?)
    }

    pub fn put(self, data: &Path, id: usize, bytes: &[u8]) -> Result<()> {
        write(&self.path(data, id), bytes)
    }
}
