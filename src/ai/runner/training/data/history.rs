//! The log records each new game's row count and split once. Walk the
//! index backwards, then stream selected trajectories in completion order.
use super::{
    super::store::{State, Store},
    schedule::Totals,
    Game, Partition, Result,
};
use serde::{Deserialize, Serialize};
use std::{
    collections::BTreeSet,
    fs::File,
    io::{BufRead, BufReader, Seek, SeekFrom},
};

#[derive(Default, Clone, Copy, Serialize, Deserialize)]
pub struct Rows {
    pub training: usize,
    pub validation: usize,
}

impl Rows {
    pub fn for_split(&mut self, partition: Partition) -> &mut usize {
        match partition {
            Partition::Train => &mut self.training,
            Partition::Valid => &mut self.validation,
            Partition::Empty => unreachable!("empty games have no rows"),
        }
    }

    pub fn count(games: &[&Game]) -> Self {
        let mut counts = Self::default();
        for game in games.iter().filter(|g| g.retained.rows != 0) {
            *counts.for_split(game.partition.unwrap()) += game.retained.rows;
        }
        counts
    }

    fn empty(self) -> bool {
        self.training == 0 && self.validation == 0
    }
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Index {
    pub totals: Totals,
    pub retained: Rows,
    pub rows: Vec<usize>,
    pub validation_games: BTreeSet<usize>,
}

impl Index {
    pub fn new(fresh: &[Game], totals: Totals, retained: Rows) -> Self {
        Self {
            totals,
            retained,
            rows: fresh.iter().map(|g| g.retained.rows).collect(),
            validation_games: fresh
                .iter()
                .filter(|g| g.partition == Some(Partition::Valid))
                .map(|g| g.id)
                .collect(),
        }
    }
}

#[derive(Deserialize)]
struct Entry {
    iteration: usize,
    games: usize,
    dataset: Index,
}

/// The log is variable-length JSONL. Locate line starts without deserializing
/// old reports, then decode only the collections needed for this window.
pub struct History<'a> {
    store: &'a Store,
    log: BufReader<File>,
    starts: Vec<u64>,
    latest: Entry,
}

fn read_entry(log: &mut BufReader<File>, start: u64, n: usize) -> Result<Entry> {
    log.seek(SeekFrom::Start(start))?;
    let mut line = Vec::new();
    log.read_until(b'\n', &mut line)?;
    let entry: Entry = serde_json::from_slice(&line)?;
    if entry.iteration != n
        || entry.games < entry.dataset.rows.len()
        || entry
            .dataset
            .validation_games
            .iter()
            .any(|&id| !(entry.games - entry.dataset.rows.len()..entry.games).contains(&id))
    {
        return Err("Invalid trajectory index in metrics.jsonl.".into());
    }
    Ok(entry)
}

impl<'a> History<'a> {
    pub fn read(store: &'a Store, state: &State, through: usize) -> Result<Self> {
        if through == 0 || through > state.progress.iteration {
            return Err(format!("Iteration {through} has not been committed.").into());
        }
        let mut log = BufReader::new(store.metrics(state)?);
        let mut starts = Vec::new();
        let mut pos = 0;
        for _ in 1..through {
            starts.push(pos);
            pos += log.skip_until(b'\n')? as u64;
            if pos >= state.metrics_bytes {
                return Err("Missing trajectory index in metrics.jsonl.".into());
            }
        }
        let latest = read_entry(&mut log, pos, through)?;
        if through == state.progress.iteration && latest.games != state.progress.games {
            return Err("Inconsistent game count in metrics.jsonl.".into());
        }
        Ok(Self {
            store,
            log,
            starts,
            latest,
        })
    }

    pub fn latest(&self) -> &Index {
        &self.latest.dataset
    }

    pub fn visit(
        mut self,
        before: usize,
        mut rows: Rows,
        mut pending: Option<usize>,
        mut add: impl FnMut(usize, &[u8], Partition, usize) -> Result<()>,
    ) -> Result<()> {
        let mut selected = Vec::new();
        let mut entry = self.latest;
        let mut end = entry.games;
        while !rows.empty() || pending.is_some() {
            if entry.games != end {
                return Err("Noncontiguous game numbers in metrics.jsonl.".into());
            }
            let first = entry.games - entry.dataset.rows.len();
            for (offset, &count) in entry.dataset.rows.iter().enumerate().rev() {
                let id = first + offset;
                if id >= before {
                    continue;
                }
                let split = if entry.dataset.validation_games.contains(&id) {
                    Partition::Valid
                } else {
                    Partition::Train
                };
                let remaining = rows.for_split(split);
                let take = count.min(*remaining);
                if pending == Some(id) {
                    pending = None;
                } else if take == 0 {
                    continue;
                }
                *remaining -= take;
                selected.push((entry.iteration, offset, id, split, take));
            }
            if rows.empty() && pending.is_none() {
                break;
            }
            let Some(pos) = self.starts.pop() else { break };
            end = first;
            entry = read_entry(&mut self.log, pos, self.starts.len() + 1)?;
        }
        if !rows.empty() || pending.is_some() {
            return Err("Replay history is missing required rows.".into());
        }
        let mut selected = selected.into_iter().rev().peekable();
        while let Some(&(iteration, ..)) = selected.peek() {
            let path = self.store.iteration(iteration).path;
            let mut reader = BufReader::new(
                File::open(&path).map_err(|e| format!("Cannot read {}: {e}", path.display()))?,
            );
            let mut line = Vec::new();
            let mut next = 0;
            while let Some(&(n, offset, id, split, limit)) = selected.peek() {
                if n != iteration {
                    break;
                }
                while next < offset {
                    reader.skip_until(b'\n')?;
                    next += 1;
                }
                line.clear();
                reader.read_until(b'\n', &mut line)?;
                if !line.ends_with(b"\n") {
                    return Err(format!("Missing game {id} in {}.", path.display()).into());
                }
                add(id, &line, split, limit)?;
                next += 1;
                selected.next();
            }
        }
        Ok(())
    }
}
