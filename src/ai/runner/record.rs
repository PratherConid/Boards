//! Durable targets are independent of the transient feature cache.
use super::{
    plan::SearchPlan,
    recipes::{self, Setup},
    streams,
    targets::Example,
    Options,
};
use crate::{
    ai::{model::EncoderOptions, Evaluate, Utility},
    event::RuleEvent,
    game::{Outcome, Position},
    Id, Result,
};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

pub const FORMAT: &str = "boards-selfplay-v8";
pub const TARGETS: &str = "search-targets-v3";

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
        added: u32,
        /// Mean outcome predictions in game order, including cheap decisions.
        outcomes: Vec<f32>,
        /// Complete visits by ordered path, before equivalent moves merge.
        sampled: Vec<(Vec<Id>, u32)>,
    },
}

/// The rule event is exactly what the interactive game tree stores.
#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Event {
    pub rule: RuleEvent,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub trace: Option<MoveTrace>,
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct MoveTrace {
    pub ply: usize,
    pub path: Vec<Id>,
    pub decision: Decision,
}

impl MoveTrace {
    pub fn new(ply: usize, mut path: Vec<Id>, finish: usize, decision: Decision) -> Self {
        path.push(finish.into());
        Self {
            ply,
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
    #[serde(default, skip_serializing_if = "EncoderOptions::is_empty")]
    pub encoder_options: EncoderOptions,
    pub teachers: Vec<Teacher>,
    pub seat_players: Vec<usize>,
    pub plan: SearchPlan,
    pub utility: crate::ai::utility::Options,
    pub plies: usize,
    pub events: Vec<Event>,
    pub result: Option<Outcome>,
    /// Terminal utilities in seat order. Replaying the rules supplies the
    /// underlying outcome targets, including any score comparisons.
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
        encoder_options: EncoderOptions,
    ) -> Result<Self> {
        if setup
            .rules
            .is_some_and(|version| version != game.info().version)
        {
            return Err("Recorded rules version does not match the game.".into());
        }
        let config = json!(game.definition());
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
            encoder_options,
            teachers,
            plan: o.plan,
            utility: Default::default(),
            events: vec![],
            examples: vec![],
            plies: 0,
            result: None,
            values: vec![],
            ownership: None,
            searches: vec![0; count],
            visits: vec![0; count],
            latency_us: vec![vec![]; count],
        })
    }

    pub fn complete<G: Evaluate>(
        &mut self,
        game: &G,
        p: &Position<G::State>,
        utility: &G::Utility,
    ) -> Result<()> {
        let result = p.result.as_ref().ok_or("Incomplete game.")?;
        self.result = Some(result.clone());
        self.utility = utility.settings();
        self.values = utility.terminal(game, p, result).utilities;
        self.ownership = game.terminal_labels(p);
        self.plies = p.ply;
        Ok(())
    }

    pub fn samples(&self) -> usize {
        self.examples.len()
    }

    /// Match standings follow the rules even when search optimizes a different payoff.
    pub fn winning_player(&self) -> Result<Option<usize>> {
        let result = self.result.as_ref().ok_or("Missing match outcome.")?;
        let [winner] = result.winners.as_slice() else {
            return Ok(None);
        };
        let seat = winner
            .checked(self.seat_players.len())
            .ok_or("Invalid winning seat.")?;
        Ok(Some(self.seat_players[seat]))
    }
}
