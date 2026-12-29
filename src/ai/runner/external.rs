//! A match opponent chooses a whole move. A single engine serves all workers.
//! Each bound player owns only the translation for its resolved game.
use super::{plan::SearchPlan, Options};
use crate::{event::RuleEvent, game::GameMetadata, go::katago, Id, Result};
use futures::future::LocalBoxFuture;

pub(crate) use super::plan::Limit;

#[derive(Clone, Debug, PartialEq)]
pub enum Program {
    KataGo(katago::Launch),
}

impl Program {
    pub(super) fn validate(&self, game: &str, plan: &SearchPlan) -> Result<()> {
        let SearchPlan::PairedMatch { budget, .. } = plan else {
            return Err("External players are only available in matches.".into());
        };
        match self {
            Self::KataGo(_) => katago::validate(game, *budget),
        }
    }

    pub(super) fn start(&self, o: &Options) -> Result<Box<dyn Engine>> {
        let limits = o.batch_limits();
        match self {
            Self::KataGo(program) => Ok(Box::new(program.start(
                super::project_root(),
                o.plan.match_limit()?,
                limits.capacity,
                limits.batch_size,
                o.runtime.inference_timeout_ms,
            )?)),
        }
    }
}

pub trait Engine: Send + Sync {
    fn protocol(&self) -> &'static str;
    fn model(&self) -> &str;
    fn bind(&self, metadata: GameMetadata<'_>) -> Result<Box<dyn Player + '_>>;
    fn finish(self: Box<Self>) -> Result<()>;
}

pub struct Turn<'a> {
    pub actor: Id,
    pub history: &'a mut dyn ExactSizeIterator<Item = &'a RuleEvent>,
}

pub struct Reply {
    /// Selections before Finish. The match checks them using the current rules.
    pub selections: Vec<usize>,
    pub visits: u32,
}

pub trait Player {
    fn choose<'a>(&'a self, turn: Turn<'a>) -> LocalBoxFuture<'a, Result<Reply>>;
}
