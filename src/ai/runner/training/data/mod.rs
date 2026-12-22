//! A dataset contains a bounded index of verified games. Sampling and
//! validation share the same store of finalized training records.
pub mod coverage;
mod features;
pub use features::Records;
mod retention;
pub use retention::Retained;
mod schedule;
mod splits;
mod stats;
pub mod window;

use super::{
    files,
    runner::{
        lineup::Selection,
        plan::SearchPlan,
        record::{Record, Teacher},
        replay,
    },
    Result,
};
use crate::Id;
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;

pub const FORMAT: &str = "boards-dataset-v10";
pub type TaskKey = (String, String, usize);

#[derive(Clone, Serialize, Deserialize)]
pub struct Locator {
    /// Run-local storage key. Online training appends in completion order.
    pub id: usize,
    pub family: String,
}

#[derive(Clone, Copy, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Partition {
    Train,
    Valid,
    Empty,
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Game {
    pub key: TaskKey,
    #[serde(flatten)]
    pub loc: Locator,
    pub partition: Option<Partition>,
    pub retained: Retained,
    pub size: usize,
    pub bytes: usize,
    pub source: usize,
    pub seed: Id,
    pub board_seed: Option<u64>,
    pub encoder: Option<String>,
    pub plan: SearchPlan,
    pub teachers: Vec<Teacher>,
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
        files::save_game(self.data, id, raw)?;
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
        let loc = Locator {
            id,
            family: r.origin.family,
        };
        Ok(Game {
            key: (r.run, r.split, r.index),
            loc,
            partition: None,
            retained,
            size,
            bytes,
            source: r.origin.source,
            seed: r.seed,
            board_seed,
            encoder: r.encoder,
            plan: r.plan,
            teachers: r.teachers,
            visits: r.visits.iter().sum(),
            events,
            ending: r.result.ok_or("Missing ending kind.")?.kind,
        })
    }
}
