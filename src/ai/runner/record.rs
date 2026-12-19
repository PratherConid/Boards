//! Durable targets are independent of the transient feature cache.
use super::{
    recipes::{self, Setup},
    streams,
    targets::Example,
    Options,
};
use crate::{
    ai::{evaluation::utilities, Evaluate},
    game::Position,
    moves::{Choice, Move},
    Id, Result,
};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

pub const FORMAT: &str = "boards-selfplay-v4";
pub const TARGETS: &str = "pruned-visits-v1";

#[derive(Serialize, Deserialize, PartialEq, Debug)]
#[serde(tag = "mode", rename_all = "camelCase", deny_unknown_fields)]
pub enum Decision {
    Recorded,
    Forced,
    Opening,
    Sample,
    Recovery,
    Search {
        full: bool,
        inherited: u32,
        #[serde(rename = "inheritedComplete")]
        inherited_complete: u32,
        added: u32,
        /// Exact paths before equivalent moves are merged. A final Finish
        /// means a complete move, otherwise a visit stopped at a prefix.
        sampled: Vec<(Vec<Id>, u32)>,
    },
}

#[derive(Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase", deny_unknown_fields)]
pub enum Event {
    Move {
        actor: Id,
        ply: usize,
        r#move: Move,
        path: Vec<Id>,
        decision: Decision,
    },
    Chance {
        outcome: String,
    },
    Resign {
        actor: Id,
    },
    Timeout {
        actor: Id,
    },
    Draw,
}

impl Event {
    pub fn played<S>(
        position: &Position<S>,
        choice: Choice,
        finish: usize,
        decision: Decision,
    ) -> Self {
        let mut path = choice.selections;
        path.push(finish.into());
        Self::Move {
            actor: position.actor,
            ply: position.ply,
            r#move: choice.r#move,
            path,
            decision,
        }
    }
}

#[derive(Serialize, Deserialize, Debug, PartialEq)]
#[serde(tag = "kind", rename_all = "camelCase", deny_unknown_fields)]
pub enum Teacher {
    Mcts {
        evaluator: String,
        policy: crate::ai::policy::Policy,
        encoder: Option<String>,
        model: Option<String>,
    },
    Sample {
        algorithm: String,
    },
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SearchPlan {
    pub visits: u32,
    pub cheap_visits: u32,
    pub cheap_probability: f64,
    pub time_ms: Option<u64>,
    pub opening: usize,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Record {
    pub format: String,
    pub targets: String,
    pub index: usize,
    pub run: String,
    pub split: String,
    pub streams: String,
    pub seed: Id,
    pub config: Value,
    pub setup_digest: String,
    pub origin: recipes::Origin,
    pub branch_length: usize,
    pub rules_version: usize,
    pub action_version: usize,
    pub encoder: Option<String>,
    pub teachers: Vec<Teacher>,
    pub seat_players: Vec<usize>,
    pub plan: SearchPlan,
    pub plies: usize,
    pub events: Vec<Event>,
    pub result: Value,
    pub values: Vec<f32>,
    pub ownership: Option<Vec<usize>>,
    pub examples: Vec<Example>,
    pub searches: Vec<u64>,
    pub visits: Vec<u64>,
    #[serde(skip)]
    pub latency_us: Vec<Vec<u64>>,
}

impl Record {
    /// The same scheduled trajectory keeps its split when replayed under
    /// another run ID or exported to a saved game and continued from there.
    pub fn lineage(&self) -> String {
        self.origin.lineage.clone().unwrap_or_else(|| {
            recipes::digest(&json!([
                self.origin.recipe,
                self.seed,
                self.split,
                self.index
            ]))
        })
    }

    pub fn new<G: Evaluate>(
        o: &Options,
        index: usize,
        setup: &Setup,
        game: &G,
        teachers: Vec<Teacher>,
        encoder: Option<String>,
    ) -> Result<Self> {
        if setup
            .rules
            .is_some_and(|version| version != game.info().version)
        {
            return Err("Recorded rules version does not match the game.".into());
        }
        let config = game.resolved_setup(&setup.config);
        let count = teachers.len();
        let seat_players = super::lineup::assignment(index, game.info().seats.len(), count)?;
        Ok(Self {
            seat_players,
            format: FORMAT.into(),
            targets: TARGETS.into(),
            run: o.run.clone(),
            index,
            split: o.split.clone(),
            streams: streams::VERSION.into(),
            seed: Id::new(o.seed),
            setup_digest: recipes::digest(&config),
            config,
            origin: setup.origin.clone(),
            branch_length: setup.branch.len(),
            rules_version: game.info().version,
            action_version: 1,
            encoder,
            teachers,
            plan: SearchPlan {
                visits: o.visits,
                cheap_visits: o.cheap_visits,
                cheap_probability: o.cheap_probability,
                time_ms: o.ms,
                opening: o.opening,
            },
            events: vec![],
            examples: vec![],
            plies: 0,
            result: Value::Null,
            values: vec![],
            ownership: None,
            searches: vec![0; count],
            visits: vec![0; count],
            latency_us: vec![vec![]; count],
        })
    }

    pub fn complete<G: Evaluate>(&mut self, game: &G, p: &Position<G::State>) -> Result<()> {
        let result = p.result.as_ref().ok_or("Incomplete game.")?;
        self.result = json!(result);
        self.values = utilities(result, game.info().seats.len());
        self.ownership = game.terminal_labels(p);
        self.plies = p.ply;
        Ok(())
    }

    pub fn samples(&self) -> usize {
        self.examples.len()
    }
}
