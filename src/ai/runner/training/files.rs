//! Publish a complete file by a same-directory rename. Writes, including
//! temporary files, only use parents resolved inside the checkout.
use super::Result;
use serde::{de::DeserializeOwned, Serialize};
use sha2::{Digest, Sha256};
use std::{
    fs::{self, File},
    io::{self, Write},
    path::{Path, PathBuf},
};

pub fn read<T: DeserializeOwned>(path: &Path) -> Result<T> {
    let data = fs::read(path).map_err(|e| format!("Cannot read {}: {e}", path.display()))?;
    Ok(serde_json::from_slice(&data)
        .map_err(|e| format!("Invalid JSON in {}: {e}", path.display()))?)
}

pub fn digest(data: &[u8]) -> String {
    format!("{:x}", Sha256::digest(data))
}

pub fn hash(path: &Path) -> Result<String> {
    let mut hash = Sha256::new();
    let mut file = File::open(path).map_err(|e| format!("Cannot open {}: {e}", path.display()))?;
    io::copy(&mut file, &mut hash)?;
    Ok(format!("{:x}", hash.finalize()))
}

pub fn verify(path: &Path, key: &str, kind: &str) -> Result<()> {
    if !path.is_file() || hash(path)? != key {
        return Err(format!("Missing or damaged {kind} at {}", path.display()).into());
    }
    Ok(())
}

pub fn checked(path: &Path, expected: &str) -> Result<Vec<u8>> {
    let data = fs::read(path).map_err(|e| format!("Cannot read {}: {e}", path.display()))?;
    if digest(&data) != expected {
        return Err(format!("Checksum mismatch for {}", path.display()).into());
    }
    Ok(data)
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

/// Content-addressed artifacts can be referenced by offline and warm-start
/// inputs. Only a digest can supply the filename.
#[derive(Clone, Copy)]
pub enum Blob {
    Game,
    Features,
    Split,
}

impl Blob {
    pub fn path(self, data: &Path, key: &str) -> Result<PathBuf> {
        if key.len() != 64 || !key.bytes().all(|b| b.is_ascii_hexdigit()) {
            return Err("Expected a SHA-256 digest for the artifact.".into());
        }
        let (dir, ext) = match self {
            Self::Game => ("games", "jsonl"),
            Self::Features => ("features", "msgpack"),
            Self::Split => ("splits", "json"),
        };
        Ok(data.join(dir).join(format!("{key}.{ext}")))
    }

    pub fn read(self, data: &Path, key: &str) -> Result<Vec<u8>> {
        checked(&self.path(data, key)?, key)
    }

    pub fn put(self, data: &Path, bytes: &[u8]) -> Result<String> {
        let key = digest(bytes);
        let path = self.path(data, &key)?;
        if path.try_exists()? {
            verify(&path, &key, "immutable artifact")?;
        } else {
            write(&path, bytes)?;
        }
        Ok(key)
    }
}
