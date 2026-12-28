//! Trajectories save the played path, search outcomes and final policy labels.
use super::{
    plan::SearchPlan,
    sources::{self, Setup},
    streams, Options,
};
use crate::{
    ai::{model::EncoderOptions, selfplay::PolicyTargets, Evaluate},
    event::RuleEvent,
    game::Outcome,
    Id, Result,
};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

pub const FORMAT: &str = "boards-selfplay-v14";

#[derive(Serialize, Deserialize, PartialEq, Debug)]
#[serde(tag = "mode", rename_all = "camelCase", deny_unknown_fields)]
pub enum Decision {
    Recorded,
    Forced,
    Opening,
    Sample,
    External {
        visits: u32,
    },
    Recovery,
    Search {
        full: bool,
        inherited: u32,
        added: u32,
        /// Mean outcome predictions in game order, including cheap decisions.
        #[serde(rename = "pairwiseAhead")]
        pairwise_ahead: Vec<f32>,
        /// Search means in seat order. A uniform evaluator or an unscored
        /// outcome can leave the entire search without a score estimate.
        #[serde(skip_serializing_if = "Option::is_none")]
        scores: Option<Vec<f32>>,
        /// Number of training copies of this decision. Zero for unselected
        /// searches and paired matches, regardless of the visit budget.
        copies: u32,
        /// One target per non-forced self-play choice, independent of copies.
        /// Paired matches do not produce training targets.
        #[serde(default, skip_serializing_if = "Vec::is_empty")]
        policies: PolicyTargets,
    },
}

impl Decision {
    /// Whether the full-search branch was chosen, and the actual visits spent.
    pub fn budget(&self) -> Option<(bool, u32)> {
        match self {
            Self::Search { full, added, .. } => Some((*full, *added)),
            Self::External { visits } => Some((true, *visits)),
            _ => None,
        }
    }

    pub fn policies(&self) -> &[Box<[f32]>] {
        match self {
            Self::Search { policies, .. } => policies,
            _ => &[],
        }
    }

    pub fn copies(&self) -> usize {
        match self {
            Self::Search { copies, .. } => *copies as usize,
            _ => 0,
        }
    }
}

/// The rule event is exactly what the interactive game tree stores.
#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Event {
    pub rule: RuleEvent,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub trace: Option<MoveTrace>,
}

impl Event {
    pub fn decision(&self) -> Option<&Decision> {
        self.trace.as_ref().map(|trace| &trace.decision)
    }

    pub fn decision_mut(&mut self) -> Option<&mut Decision> {
        self.trace.as_mut().map(|trace| &mut trace.decision)
    }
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

#[derive(Clone, Serialize, Deserialize, Debug, PartialEq)]
#[serde(tag = "kind", rename_all = "camelCase", deny_unknown_fields)]
pub enum Teacher {
    External {
        protocol: String,
        model: String,
    },
    Mcts {
        evaluator: String,
        encoder: Option<String>,
        model: Option<String>,
        /// A match opponent can optimize a different objective than the
        /// common one used to report the game. Self-play has just one.
        #[serde(rename = "modelUtility", skip_serializing_if = "Option::is_none")]
        model_utility: Option<crate::ai::utility::Options>,
    },
    Sample {
        algorithm: String,
    },
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Record {
    pub format: String,
    pub index: usize,
    pub run: String,
    pub split: String,
    pub streams: String,
    pub seed: Id,
    pub config: Value,
    pub origin: sources::Origin,
    pub branch_length: usize,
    pub rules_version: usize,
    pub action_version: usize,
    pub encoder: Option<String>,
    #[serde(default, skip_serializing_if = "EncoderOptions::is_empty")]
    pub encoder_options: EncoderOptions,
    pub teachers: Vec<Teacher>,
    pub seat_players: Vec<usize>,
    pub plan: SearchPlan,
    /// Objective of the terminal labels. A paired match never trains on them.
    pub utility: crate::ai::utility::Options,
    pub plies: usize,
    pub events: Vec<Event>,
    pub result: Option<Outcome>,
    /// Terminal utilities in seat order. Replaying the rules supplies the
    /// underlying outcome targets, including any score comparisons.
    pub utilities: Vec<f32>,
    pub ownership: Option<Vec<usize>>,
    pub searches: Vec<u64>,
    pub visits: Vec<u64>,
    #[serde(skip)]
    pub latency_us: Vec<Vec<u64>>,
    /// Like search latency, these diagnostics live only until the game is reported.
    #[serde(skip)]
    pub counts: Vec<(&'static str, Vec<usize>)>,
}

impl Record {
    pub fn new<G: Evaluate>(
        o: &Options,
        index: usize,
        setup: &Setup,
        game: &G,
        count: usize,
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
        let seat_players = super::lineup::assignment(index, game.info().seats.len(), count)?;
        Ok(Self {
            seat_players,
            format: FORMAT.into(),
            run: o.run.clone(),
            index,
            split: o.split.clone(),
            streams: streams::VERSION.into(),
            seed: Id::new(o.seed),
            config,
            origin: setup.origin.clone(),
            branch_length: setup.branch.len(),
            rules_version: game.info().version,
            action_version: 1,
            encoder,
            encoder_options,
            teachers: Vec::new(),
            plan: o.plan,
            utility: Default::default(),
            events: vec![],
            plies: 0,
            result: None,
            utilities: vec![],
            ownership: None,
            searches: vec![0; count],
            visits: vec![0; count],
            latency_us: vec![vec![]; count],
            counts: vec![],
        })
    }

    pub fn samples(&self) -> usize {
        self.events
            .iter()
            .filter_map(Event::decision)
            .map(|decision| decision.policies().len() * decision.copies())
            .sum()
    }

    pub fn searched(&mut self, player: usize, visits: u32, started: std::time::Instant) {
        self.searches[player] += 1;
        self.visits[player] += u64::from(visits);
        self.latency_us[player].push(started.elapsed().as_micros() as u64);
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
