//! Validated execution settings shared by the CLI and the training orchestrator.
use super::{
    encoding::EncoderArgs,
    plan::{Limit, SearchPlan},
    runtime::Runtime,
    schedule::Pool,
    service::PlayerSpec,
};
use crate::{ai::grid::GridSpec, Result};
use std::{ops::Range, path::PathBuf};

pub enum Tasks {
    Range(Range<usize>),
    Selected(Vec<usize>),
}

impl Tasks {
    pub fn len(&self) -> usize {
        match self {
            Self::Range(r) => r.len(),
            Self::Selected(indices) => indices.len(),
        }
    }

    pub fn index(&self, offset: usize) -> usize {
        match self {
            Self::Range(r) => r.start + offset,
            Self::Selected(indices) => indices[offset],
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
    pub output: Option<PathBuf>,
    pub encoder: EncoderArgs,
    pub grid: Option<GridSpec>,
}

impl Options {
    pub fn prepare(&mut self) -> Result<()> {
        self.plan.validate()?;
        for source in &self.pool.items {
            crate::ai::utility::resolve(source.game()?, &self.utility)?;
        }
        self.runtime.validate()?;
        let games = self.tasks.len();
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
        runtime.workers = runtime.workers.min(games);
        runtime.slots = runtime.slots.min(games.div_ceil(runtime.workers));
        Ok(())
    }
}
