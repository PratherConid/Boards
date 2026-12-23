//! Validated execution settings shared by the CLI and the training orchestrator.
use super::{
    encoding::EncoderArgs,
    plan::{Limit, SearchPlan},
    runtime::Runtime,
    schedule::Pool,
    service::PlayerSpec,
};
use crate::{ai::grid::GridSpec, Result};
use std::{collections::BTreeSet, ops::Range, path::PathBuf};

pub enum Tasks {
    Range(Range<usize>),
    Selected(Vec<usize>),
    /// Training stops after this many completions. The next draw is independent
    /// of the number of games that have finished.
    Training {
        target: usize,
        first: usize,
        recovered: BTreeSet<usize>,
    },
}

impl Tasks {
    pub fn target(&self) -> usize {
        match self {
            Self::Range(r) => r.len(),
            Self::Selected(indices) => indices.len(),
            Self::Training { target, .. } => *target,
        }
    }

    pub fn next(&self, offset: &mut usize) -> Result<Option<usize>> {
        let index = match self {
            Self::Range(range) => range.clone().nth(*offset),
            Self::Selected(indices) => indices.get(*offset).copied(),
            Self::Training {
                first, recovered, ..
            } => loop {
                let index = first.checked_add(*offset).ok_or("Task index overflow.")?;
                if !recovered.contains(&index) {
                    break Some(index);
                }
                *offset = offset.checked_add(1).ok_or("Task index overflow.")?;
            },
        };
        if index.is_some() {
            *offset = offset.checked_add(1).ok_or("Task index overflow.")?;
        }
        Ok(index)
    }
}

/// Standalone commands create a new log. Training supplies its checked,
/// positioned file so completed records survive an interrupted collection.
pub enum Output {
    New(PathBuf),
    Open(std::fs::File),
}

impl Output {
    pub fn writer(self) -> Result<std::io::BufWriter<std::fs::File>> {
        match self {
            Self::New(path) => super::create_records(&path),
            Self::Open(file) => Ok(std::io::BufWriter::new(file)),
        }
    }
}

pub struct Options {
    pub runtime: Runtime,
    pub pool: Pool,
    pub run: String,
    pub split: String,
    pub branch: Option<usize>,
    pub tasks: Tasks,
    pub max_events: usize,
    pub plan: SearchPlan,
    pub utility: crate::ai::utility::Options,
    pub seed: u64,
    pub model: PlayerSpec,
    pub against: Option<PlayerSpec>,
    pub output: Option<Output>,
    pub encoder: EncoderArgs,
    pub grid: Option<GridSpec>,
}

impl Options {
    pub fn prepare(&mut self) -> Result<()> {
        self.plan.validate()?;
        for source in self.pool.sources() {
            crate::ai::utility::resolve(source.game()?, &self.utility)?;
        }
        self.runtime.validate()?;
        let games = self.tasks.target();
        if games == 0 || self.max_events == 0 || self.run.is_empty() || self.split.is_empty() {
            return Err(
                "Expected games, a positive event limit, run and split identifiers.".into(),
            );
        }
        if self.plan.paired() != self.against.is_some() {
            return Err("Specify --against for a match.".into());
        }
        if self.plan.paired()
            && !matches!(&self.tasks, Tasks::Range(r) if r.start.is_multiple_of(2) && games.is_multiple_of(2))
        {
            return Err("Paired matches require complete pairs of tasks.".into());
        }
        if let Tasks::Selected(indices) = &self.tasks {
            if indices.windows(2).any(|w| w[0] >= w[1]) {
                return Err("Use sorted unique task indices.".into());
            }
        }
        if !self.plan.paired() && self.output.is_none() {
            return Err("Specify --output for self-play.".into());
        }
        let runtime = &mut self.runtime;
        // A synchronous search must never run down a waiting game's clock.
        if matches!(
            self.plan,
            SearchPlan::PairedMatch {
                budget: Limit::TimeMs(_),
                ..
            }
        ) {
            runtime.slots = 1;
        }
        if !matches!(self.tasks, Tasks::Training { .. }) {
            runtime.workers = runtime.workers.min(games);
            runtime.slots = runtime.slots.min(games.div_ceil(runtime.workers));
        }
        Ok(())
    }
}
