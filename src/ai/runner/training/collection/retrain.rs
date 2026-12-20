//! Merge by original task identity. Import raw records even from snapshots,
//! so changing the learner never trusts the producer's derived tensors.
use super::{
    data::{self, window::Snapshot, Partition},
    files::{self, Blob},
    Index, Record, Result,
};
use crate::ai::runner::training::run::SourceFile;
use serde_json::{json, Value};
use std::{
    fs::File,
    io::{BufRead, BufReader},
};

pub(super) fn read(
    input: &SourceFile,
    index: &mut Index,
    records: &mut data::Records,
) -> Result<Value> {
    let path = &input.path;
    files::verify(path, &input.digest, "retraining input")?;
    let before = index.len();
    let mut count = 0;
    let mut add = |mut bytes: Vec<u8>, split: Option<Partition>| -> Result<()> {
        count += 1;
        while matches!(bytes.last(), Some(b'\r' | b'\n')) {
            bytes.pop();
        }
        bytes.push(b'\n');
        let record: Record =
            serde_json::from_slice(&bytes).map_err(|e| format!("Record {count}: {e}"))?;
        let task = (record.run.clone(), record.split.clone(), record.index);
        if let Some(existing) = index.get_mut(&task) {
            if existing.loc.raw != files::digest(&bytes) {
                return Err(format!("Different records for task {task:?}.").into());
            }
            match (existing.partition, split) {
                (Some(a), Some(b)) if a != b => {
                    return Err(format!("Conflicting partitions for {task:?}.").into())
                }
                (None, Some(p)) => existing.partition = Some(p),
                _ => (),
            }
        } else {
            index.insert(task, records.verify(record, &bytes, split, None)?);
        }
        Ok(())
    };
    if path
        .extension()
        .is_some_and(|s| s.eq_ignore_ascii_case("json"))
    {
        let snapshot: Snapshot = files::read(path)?;
        if snapshot.format != data::FORMAT {
            return Err("Expected a Boards dataset snapshot.".into());
        }
        let data = path
            .parent()
            .ok_or("Missing dataset directory.")?
            .join(snapshot.data);
        for item in snapshot.games {
            add(Blob::Game.read(&data, &item.loc.raw)?, item.partition)?;
        }
    } else {
        for line in BufReader::new(File::open(path)?).split(b'\n') {
            add(line?, None)?;
        }
    }
    if count == 0 {
        return Err("No retraining games in the input.".into());
    }
    let unique = index.len() - before;
    Ok(json!({"path":path,"unique":unique,"duplicates":count-unique}))
}
