use super::{
    sources::{Declaration, Opening, Source, SourceGenerator},
    streams::Streams,
    Options,
};
use crate::{
    ai::generation::{Draw, Generator},
    Result,
};
use std::sync::{Arc, Mutex, OnceLock};

/// Explicit evaluation quotas count pairs, independent of the self-play draw.
#[derive(Clone)]
struct Pairs {
    sources: Option<Arc<[Source]>>,
    ends: Arc<[usize]>,
}

impl Pairs {
    fn source(&self, pair: usize) -> usize {
        let slot = pair % self.ends.last().unwrap();
        self.ends.partition_point(|&end| end <= slot)
    }
}

#[derive(Clone)]
pub struct Pool {
    sources: Arc<[Source]>,
    play: Arc<Generator<usize>>,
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
    pub fn new(generator: &SourceGenerator) -> Result<Self> {
        Ok(Self {
            sources: prepare(generator.alternatives())?,
            play: Arc::new(generator.indices()),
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
        // Evaluation::validate has checked the count, positivity and total.
        let mut total = 0;
        let ends = quotas
            .iter()
            .map(|n| {
                total += n;
                total
            })
            .collect();
        self.pairs = Some(Pairs { sources, ends });
        Ok(self)
    }

    /// Explicit evaluation pools are already checked before training.
    /// Standalone matches can instead draw from the self-play generator.
    pub fn check_pairing(&self) -> Result<()> {
        if self.pairs.is_none() {
            check_pairs(&self.sources)?;
        }
        Ok(())
    }

    pub fn selfplay_sources(&self) -> &[Source] {
        &self.sources
    }

    fn active(&self, paired: bool) -> (&[Source], Option<&Pairs>) {
        let pairs = self.pairs.as_ref().filter(|_| paired);
        let sources = pairs
            .and_then(|p| p.sources.as_deref())
            .unwrap_or(&self.sources);
        (sources, pairs)
    }

    pub fn sources_for(&self, plan: &super::plan::SearchPlan) -> &[Source] {
        self.active(plan.paired()).0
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
        let (sources, pairs) = self.active(streams.paired);
        let source = match pairs {
            Some(pairs) => pairs.source(streams.sample),
            None => Draw::new(&|path| streams.shared(path)).field("sources", self.play.as_ref()),
        };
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

type SharedOpening = Arc<OnceLock<Result<Arc<Opening>>>>;

struct Cursor {
    offset: usize,
    next: Option<SharedOpening>,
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
