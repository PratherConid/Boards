use super::{
    sources::{Declaration, Opening, Source},
    streams::Streams,
    Options,
};
use crate::Result;
use std::sync::{Arc, Mutex, OnceLock};

/// One cumulative quota per source. A resumed task keeps its assignment.
#[derive(Clone)]
struct Cycle(Arc<[usize]>);

impl Cycle {
    fn new(weights: impl IntoIterator<Item = usize>, count: usize) -> Result<Self> {
        let mut ends = Vec::with_capacity(count);
        let mut total = 0usize;
        for weight in weights {
            total = total
                .checked_add(weight)
                .filter(|_| weight > 0)
                .ok_or("Expected positive source weights with a finite sum.")?;
            ends.push(total);
        }
        if ends.len() != count || count == 0 {
            return Err("Expected one quota per source in a nonempty pool.".into());
        }
        Ok(Self(ends.into()))
    }

    fn source(&self, sample: usize) -> usize {
        let slot = sample % self.0.last().unwrap();
        self.0.partition_point(|&end| end <= slot)
    }
}

/// Match quotas always apply to pairs. An omitted list reuses the play sources.
#[derive(Clone)]
struct Pairs {
    sources: Option<Arc<[Source]>>,
    quota: Cycle,
}

#[derive(Clone)]
pub struct Pool {
    sources: Arc<[Source]>,
    play: Cycle,
    pairs: Option<Pairs>,
}

fn prepare(declarations: &[Declaration]) -> Result<Arc<[Source]>> {
    declarations
        .iter()
        .enumerate()
        .map(|(i, source)| source.prepare().map_err(|e| format!("Source {i}: {e}")))
        .collect()
}

fn check_pairs(sources: &[Source]) -> Result<()> {
    for (i, source) in sources.iter().enumerate() {
        source
            .check_pairing()
            .map_err(|e| format!("Match source {i}: {e}"))?;
    }
    Ok(())
}

impl Pool {
    pub fn new(declarations: &[Declaration]) -> Result<Self> {
        Ok(Self {
            sources: prepare(declarations)?,
            play: Cycle::new(declarations.iter().map(|s| s.weight), declarations.len())?,
            pairs: None,
        })
    }

    pub fn with_pairs(
        mut self,
        declarations: Option<&[Declaration]>,
        quotas: &[usize],
    ) -> Result<Self> {
        let sources = declarations.map(prepare).transpose()?;
        let active = sources.as_deref().unwrap_or(&self.sources);
        check_pairs(active)?;
        let quota = Cycle::new(quotas.iter().copied(), active.len())?;
        self.pairs = Some(Pairs { sources, quota });
        Ok(self)
    }

    /// Explicit evaluation pools are already checked before training.
    /// Standalone matches can instead use a plain self-play source list.
    pub fn check_pairing(&self) -> Result<()> {
        if self.pairs.is_none() {
            check_pairs(&self.sources)?;
        }
        Ok(())
    }

    fn cycle(&self, paired: bool) -> (&[Source], &Cycle) {
        match &self.pairs {
            Some(pairs) if paired => (
                pairs.sources.as_deref().unwrap_or(&self.sources),
                &pairs.quota,
            ),
            _ => (&self.sources, &self.play),
        }
    }

    pub fn selfplay_sources(&self) -> &[Source] {
        &self.sources
    }

    pub fn sources_for(&self, plan: &super::plan::SearchPlan) -> &[Source] {
        self.cycle(plan.paired()).0
    }

    /// Model checks need a second pass only for a separate evaluation pool.
    pub fn separate_evaluation_sources(&self) -> Option<&[Source]> {
        self.pairs.as_ref()?.sources.as_deref()
    }

    pub fn resolve(&self, options: &Options, index: usize) -> Result<Opening> {
        self.draw(&Streams::new(options, index), options.branch)
            .map_err(|e| {
                format!(
                    "{} task {index}, run seed {}: {e}",
                    options.split, options.seed
                )
            })
    }

    pub fn draw(&self, streams: &Streams, branch: Option<usize>) -> Result<Opening> {
        let (sources, cycle) = self.cycle(streams.paired);
        let source = cycle.source(streams.sample);
        sources[source]
            .resolve(source, streams, branch)
            .map_err(|e| {
                format!(
                    "Source {source}, board/setup seeds {:?}: {e}",
                    streams.setup_seeds()
                )
            })
    }
}

type Draw = Arc<OnceLock<Result<Arc<Opening>>>>;

struct Cursor {
    offset: usize,
    next: Option<Draw>,
}

pub struct Schedule(Mutex<Cursor>);

impl Schedule {
    pub fn new(o: &Options) -> Result<Self> {
        // A training round may already have a game in every slot. Resolve
        // new training boards only when a worker actually takes their draw.
        let first = if matches!(o.tasks, super::options::Tasks::Training { .. }) {
            None
        } else {
            let index = o.tasks.next(&mut 0)?.ok_or("Empty schedule.")?;
            let setup = o.pool.resolve(o, index)?;
            Some(Arc::new(OnceLock::from(Ok(Arc::new(setup)))))
        };
        Ok(Self(Mutex::new(Cursor {
            offset: 0,
            next: first,
        })))
    }

    /// Reserve the index under the lock. Cleg and asset loading can run in
    /// parallel for unrelated games. Only reversed seats share a draw.
    pub fn next(&self, o: &Options) -> Result<Option<(usize, Arc<Opening>)>> {
        let mut cursor = self.0.lock().map_err(|_| "Setup scheduling failed.")?;
        let Some(index) = o.tasks.next(&mut cursor.offset)? else {
            return Ok(None);
        };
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
