use super::{recipes::Setup, streams::Streams, Options};
use crate::Result;
use serde_json::Value;
use std::sync::{Arc, Mutex};

/// Positive integer weights are quotas for one cycle. Interrupted tasks
/// retain their original source assignment when resubmitted by index.
#[derive(Default)]
pub struct Pool {
    pub items: Vec<Value>,
    cumulative: Vec<usize>,
}

impl Pool {
    pub fn push(&mut self, source: Value, weight: usize) -> Result<()> {
        let total = self.cumulative.last().copied().unwrap_or(0);
        self.cumulative.push(
            total
                .checked_add(weight)
                .filter(|&n| n > total)
                .ok_or("Expected positive source weights with a finite sum.")?,
        );
        self.items.push(source);
        Ok(())
    }

    pub fn read(path: &str) -> Result<Self> {
        let bytes = std::fs::read(path).map_err(|e| format!("Cannot read {path}: {e}"))?;
        let mut pool = Self::default();
        pool.load(serde_json::from_slice(&bytes).map_err(|e| e.to_string())?)?;
        Ok(pool)
    }

    pub fn load(&mut self, value: Value) -> Result<()> {
        if let Some(pool) = value.get("sources") {
            let sources = pool
                .as_array()
                .filter(|s| !s.is_empty())
                .ok_or("Empty recipe pool.")?;
            for entry in sources {
                let weight = match entry.get("weight") {
                    Some(x) => serde_json::from_value(x.clone())
                        .map_err(|_| "Expected a source weight.")?,
                    None => 1,
                };
                self.push(
                    entry.get("recipe").ok_or("Missing source recipe.")?.clone(),
                    weight,
                )?;
            }
            Ok(())
        } else {
            self.push(value, 1)
        }
    }

    pub fn resolve(&self, options: &Options, index: usize) -> Result<Setup> {
        self.draw(&Streams::new(options, index), options.branch)
            .map_err(|e| format!("Task {index}: {e}"))
    }

    pub fn draw(&self, streams: &Streams, branch: Option<usize>) -> Result<Setup> {
        let slot = streams.sample % self.cumulative.last().unwrap();
        let source = self.cumulative.partition_point(|&n| n <= slot);
        let seeds = ["board", "setup"].map(|label| streams.shared(label).index_u64(1 << 32) as u32);
        Setup::resolve(&self.items[source], source, seeds, branch)
            .map_err(|e| format!("Source {source}: {e}"))
    }
}

struct Cursor {
    offset: usize,
    ready: Option<Arc<Setup>>,
}

pub struct Schedule(Mutex<Cursor>);

impl Schedule {
    pub fn new(first: Setup) -> Self {
        Self(Mutex::new(Cursor {
            offset: 0,
            ready: Some(Arc::new(first)),
        }))
    }

    /// Only setup dispatch is serialized. The paired game sees the very
    /// same resolved graph and opening, even on a different worker.
    pub fn next(&self, o: &Options) -> Result<Option<(usize, Arc<Setup>)>> {
        let mut cursor = self.0.lock().map_err(|_| "Setup scheduling failed.")?;
        if cursor.offset >= o.games {
            return Ok(None);
        }
        let index = o.index(cursor.offset);
        cursor.offset += 1;
        let setup = match cursor.ready.take() {
            Some(setup) => setup,
            None => Arc::new(o.pool.resolve(o, index)?),
        };
        if o.against.is_some() && index.is_multiple_of(2) {
            cursor.ready = Some(Arc::clone(&setup));
        }
        Ok(Some((index, setup)))
    }
}
