//! A dataset contains a bounded index of verified games. Sampling and
//! validation share the same store of finalized training records.
mod coverage;
mod features;
pub mod history;
pub use features::Records;
mod retention;
pub use retention::Retained;
mod schedule;
mod splits;
mod stats;
pub mod window;

use super::{
    runner::{
        lineup::Selection,
        record::{Record, Teacher},
        replay,
    },
    Result,
};
use std::collections::BTreeMap;

pub type TaskKey = (String, String, usize);

#[derive(Clone, Copy, PartialEq)]
pub enum Partition {
    Train,
    Valid,
    Empty,
}

#[derive(Clone)]
pub struct Game {
    pub key: TaskKey,
    /// Run-local storage key. Online training appends in completion order.
    pub id: usize,
    pub partition: Option<Partition>,
    pub retained: Retained,
    pub size: usize,
    pub bytes: usize,
    pub source: usize,
    pub board_seed: Option<u64>,
    pub encoder: Option<String>,
    pub uniform: bool,
    pub visits: u64,
    pub events: BTreeMap<String, usize>,
    pub ending: crate::game::Termination,
}

impl Records<'_> {
    pub fn verify(
        &mut self,
        id: usize,
        r: Record,
        raw: &[u8],
        teacher: Option<&Selection>,
        rows: Option<usize>,
    ) -> Result<Game> {
        if r.utility != *self.utility {
            return Err(format!("Task {} uses different game utility settings.", r.index).into());
        }
        let game = replay::decode(&r, self.model, teacher)?.game;
        let retained = Retained::tail(&game, rows.unwrap_or_else(|| r.samples()));
        let size = game.topology.vertices();
        if !game.decisions.is_empty() {
            self.games.insert(id, game);
        }
        Game::metadata(id, r, raw.len(), size, retained)
    }
}

impl Game {
    fn metadata(
        id: usize,
        r: Record,
        bytes: usize,
        size: usize,
        retained: Retained,
    ) -> Result<Self> {
        let events = stats::event_counts(&r);
        let board_seed = r.origin.board_seed();
        Ok(Game {
            key: (r.run, r.split, r.index),
            id,
            partition: None,
            retained,
            size,
            bytes,
            source: r.origin.source,
            board_seed,
            encoder: r.encoder,
            uniform: matches!(r.teachers.as_slice(),
                [Teacher::Mcts { evaluator, .. }] if evaluator == super::runner::lineup::UNIFORM),
            visits: r.visits.iter().sum(),
            events,
            ending: r.result.ok_or("Missing ending kind.")?.kind,
        })
    }
}
