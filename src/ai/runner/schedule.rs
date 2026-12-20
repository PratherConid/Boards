use super::{
    recipes::{Declaration, Setup, Source},
    streams::Streams,
    Options,
};
use crate::Result;
use serde_json::Value;
use std::sync::{Arc, Mutex, OnceLock};

/// Positive integer weights are quotas for one cycle. Interrupted tasks
/// retain their original source assignment when resubmitted by index.
#[derive(Default)]
pub struct Pool {
    pub items: Vec<Source>,
    cumulative: Vec<usize>,
}

impl Pool {
    pub fn push(&mut self, source: Value) -> Result<()> {
        self.add(Declaration::single(source))
    }

    pub fn new(sources: impl IntoIterator<Item = Declaration>) -> Result<Self> {
        let mut pool = Self::default();
        for source in sources {
            pool.add(source)?;
        }
        if pool.items.is_empty() {
            return Err("Empty recipe pool.".into());
        }
        Ok(pool)
    }

    fn add(&mut self, declaration: Declaration) -> Result<()> {
        let weight = declaration.weight;
        let source = declaration
            .prepare()
            .map_err(|e| format!("Source {}: {e}", self.items.len()))?;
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
                self.add(
                    serde_json::from_value(entry.clone())
                        .map_err(|e| format!("Invalid source: {e}"))?,
                )?;
            }
            Ok(())
        } else {
            self.push(value)
        }
    }

    pub fn resolve(&self, options: &Options, index: usize) -> Result<Setup> {
        self.draw(&Streams::new(options, index), options.branch)
            .map_err(|e| {
                format!(
                    "{} task {index}, run seed {}: {e}",
                    options.split, options.seed
                )
            })
    }

    pub fn draw(&self, streams: &Streams, branch: Option<usize>) -> Result<Setup> {
        let slot = streams.sample % self.cumulative.last().unwrap();
        let source = self.cumulative.partition_point(|&n| n <= slot);
        let seeds = streams.setup_seeds();
        self.items[source]
            .resolve(source, seeds, branch)
            .map_err(|e| format!("Source {source}, board/setup seeds {seeds:?}: {e}"))
    }
}

type Draw = Arc<OnceLock<Result<Arc<Setup>>>>;

struct Cursor {
    offset: usize,
    next: Option<Draw>,
}

pub struct Schedule(Mutex<Cursor>);

impl Schedule {
    pub fn new(first: Setup) -> Self {
        Self(Mutex::new(Cursor {
            offset: 0,
            next: Some(Arc::new(OnceLock::from(Ok(Arc::new(first))))),
        }))
    }

    /// Reserve the index under the lock. Cleg and asset loading can run in
    /// parallel for unrelated games. Only reversed seats share a draw.
    pub fn next(&self, o: &Options) -> Result<Option<(usize, Arc<Setup>)>> {
        let mut cursor = self.0.lock().map_err(|_| "Setup scheduling failed.")?;
        if cursor.offset >= o.tasks.len() {
            return Ok(None);
        }
        let index = o.tasks.index(cursor.offset);
        cursor.offset += 1;
        let mut draw = cursor.next.take();
        if o.plan.paired() && index.is_multiple_of(2) {
            cursor.next = Some(Arc::clone(draw.get_or_insert_default()));
        }
        drop(cursor);

        let setup = match draw {
            Some(shared) => shared
                .get_or_init(|| o.pool.resolve(o, index & !1).map(Arc::new))
                .clone()?,
            None => Arc::new(o.pool.resolve(o, index)?),
        };
        Ok(Some((index, setup)))
    }
}
