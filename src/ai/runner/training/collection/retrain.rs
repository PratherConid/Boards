//! Stream a union of raw files and historical windows into one trajectory.
//! Only duplicate tasks require a second read, to check byte-for-byte equality.
use super::{
    super::{
        data::{history::History, Game, Partition, TaskKey},
        run::Import,
    },
    files,
    runner::record::Record,
    Collection, Iteration, Log, Records, Result, Run, Store,
};
use serde_json::{json, Value};
use std::{
    collections::BTreeMap,
    fs::File,
    io::{BufRead, BufReader, Read, Seek, SeekFrom, Write},
};

pub(super) fn collect(
    run: &Run,
    work: &Iteration,
    records: &mut Records,
    log: Log,
) -> Result<Collection> {
    log.line(format_args!(
        "Offline replay   sources={}",
        run.retrain.len()
    ));
    let mut index = BTreeMap::new();
    let mut reports = vec![];
    files::stage(&work.partial(), |path| {
        let mut output = File::options().read(true).append(true).open(path)?;
        for input in &run.retrain {
            match read(input, &mut index, records, &mut output) {
                Ok(item) => reports.push(item),
                Err(error) => return super::reject(work, &input.path, index.len(), error),
            }
        }
        Ok(())
    })?;
    let report = json!({
        "offline":true, "attempts":[], "verifiedGames":index.len(), "gamesMissingTelemetry":0,
        "imports":reports, "learnerEncoder":records.model.contract.encoder
    });
    let mut games: Vec<_> = index.into_values().map(|(game, _)| game).collect();
    games.sort_unstable_by_key(|g| g.id);
    Ok(Collection {
        games,
        next_task: 0,
        report,
    })
}

fn read(
    input: &Import,
    index: &mut BTreeMap<TaskKey, (Game, u64)>,
    records: &mut Records,
    output: &mut File,
) -> Result<Value> {
    let path = &input.path;
    let before = index.len();
    let mut count = 0;
    let mut add = |bytes: &[u8], split: Option<Partition>, rows: Option<usize>| -> Result<()> {
        count += 1;
        let record: Record =
            serde_json::from_slice(bytes).map_err(|e| format!("Record {count}: {e}"))?;
        let total = record.samples();
        if rows.is_some_and(|n| n > total || n == 0 && total > 0) {
            return Err("Invalid retained row count.".into());
        }
        let task = (record.run.clone(), record.split.clone(), record.index);
        if let Some((existing, offset)) = index.get_mut(&task) {
            output.seek(SeekFrom::Start(*offset))?;
            let mut original = vec![0; existing.bytes];
            output.read_exact(&mut original)?;
            if original != bytes {
                return Err(format!("Different records for task {task:?}.").into());
            }
            match (existing.partition, split) {
                (Some(a), Some(b)) if a != b => {
                    return Err(format!("Conflicting partitions for {task:?}.").into())
                }
                (None, Some(p)) => existing.partition = Some(p),
                _ => (),
            }
            // A raw game supplies all rows. Two suffixes contribute their union.
            let rows = rows.unwrap_or(total);
            if rows > existing.retained.rows {
                existing.retained = records.retained(existing.id, rows)?;
            }
        } else {
            let mut game = records.verify(index.len(), record, bytes, None, rows)?;
            game.partition = split;
            let offset = output.seek(SeekFrom::End(0))?;
            output.write_all(bytes)?;
            index.insert(task, (game, offset));
        }
        Ok(())
    };
    if let Some(iteration) = input.iteration {
        let store = Store { root: path.clone() };
        let history = History::read(&store, &store.state()?, iteration)?;
        let retained = history.latest().retained;
        history.visit(usize::MAX, retained, None, |_, line, split, rows| {
            add(line, Some(split), Some(rows))
        })?;
    } else {
        for line in BufReader::new(File::open(path)?).split(b'\n') {
            let mut bytes = line?;
            if bytes.last() == Some(&b'\r') {
                bytes.pop();
            }
            bytes.push(b'\n');
            add(&bytes, None, None)?;
        }
    }
    if count == 0 {
        return Err("No retraining games in the input.".into());
    }
    let unique = index.len() - before;
    Ok(json!({"path":path,"iteration":input.iteration,"unique":unique,"duplicates":count-unique}))
}
