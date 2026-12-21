//! Merge by original task identity. Import raw records even from snapshots,
//! so changing the learner never trusts the producer's derived tensors.
use super::{
    data::{self, window::Snapshot, Partition},
    files::{self, Blob},
    Index, Record, Result,
};
use serde_json::{json, Value};
use std::{
    fs::File,
    io::{BufRead, BufReader},
    path::Path,
};

pub(super) fn read(path: &Path, index: &mut Index, records: &mut data::Records) -> Result<Value> {
    let before = index.len();
    let mut count = 0;
    let mut add =
        |mut bytes: Vec<u8>, split: Option<Partition>, rows: Option<usize>| -> Result<()> {
            count += 1;
            while matches!(bytes.last(), Some(b'\r' | b'\n')) {
                bytes.pop();
            }
            bytes.push(b'\n');
            let record: Record =
                serde_json::from_slice(&bytes).map_err(|e| format!("Record {count}: {e}"))?;
            let task = (record.run.clone(), record.split.clone(), record.index);
            if let Some(existing) = index.get_mut(&task) {
                if records.raw(existing.loc.id)? != bytes {
                    return Err(format!("Different records for task {task:?}.").into());
                }
                match (existing.partition, split) {
                    (Some(a), Some(b)) if a != b => {
                        return Err(format!("Conflicting partitions for {task:?}.").into())
                    }
                    (None, Some(p)) => existing.partition = Some(p),
                    _ => (),
                }
                // The union of two suffixes is the longer one. A raw game
                // supplies all rows, even when a snapshot was imported first.
                let rows = rows.unwrap_or(record.examples.len());
                if rows > existing.retained.rows {
                    existing.retained = data::Retained::tail(&record.examples, rows)?;
                }
            } else {
                let mut game = records.verify(index.len(), record, &bytes, None, rows)?;
                game.partition = split;
                index.insert(task, game);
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
            add(
                Blob::Game.read(&data, item.loc.id)?,
                item.partition,
                Some(item.retained.rows),
            )?;
        }
    } else {
        for line in BufReader::new(File::open(path)?).split(b'\n') {
            add(line?, None, None)?;
        }
    }
    if count == 0 {
        return Err("No retraining games in the input.".into());
    }
    let unique = index.len() - before;
    Ok(json!({"path":path,"unique":unique,"duplicates":count-unique}))
}
