use crate::{
    game::{GameId, Info, Setting},
    graph::Graph,
    moves::MoveOption,
    Id, Result,
};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::HashSet;

#[derive(Serialize, Deserialize, Clone, PartialEq)]
#[serde(deny_unknown_fields)]
pub struct Turn {
    pub player: Id,
    pub stones: Vec<u64>,
    #[serde(default)]
    pub protected: Vec<u64>,
    #[serde(default)]
    pub friendly: Vec<u64>,
}
#[derive(Serialize, Deserialize, PartialEq, Default, Clone, Copy)]
#[serde(rename_all = "lowercase")]
pub enum Ko {
    Simple,
    Positional,
    #[default]
    Situational,
}
#[derive(Serialize, Deserialize, PartialEq, Default, Clone, Copy)]
#[serde(rename_all = "lowercase")]
pub enum Scoring {
    Stone,
    Territoryonly,
    #[default]
    Area,
    Territory,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Config {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub cleg: Option<crate::cleg::Origin>,
    #[serde(skip)]
    pub program: Option<String>,
    pub seat_count: usize,
    pub stones: Vec<String>,
    pub turns: Vec<Turn>,
    pub stone_owners: Vec<Vec<u64>>,
    pub player_limits: Vec<Vec<Option<u64>>>,
    pub global_limits: Vec<Option<u64>>,
    pub komi: Vec<f64>,
    pub setup: Vec<u64>,
    #[serde(default)]
    pub ko_rule: Ko,
    #[serde(default)]
    pub score_rule: Scoring,
    #[serde(default)]
    pub forced_pass_only: bool,
    #[serde(default)]
    pub allow_suicide: bool,
    pub max_plies: Option<u64>,
}

impl Turn {
    pub(super) fn validate(&mut self, n: usize, m: usize) -> Result<()> {
        if self.player >= Id::from(n) {
            return Err("Invalid turn seat.".into());
        }
        check_ids(&mut self.stones, 1, m as u64 + 1, "offered stones")?;
        check_ids(&mut self.protected, 1, m as u64 + 1, "protected stones")?;
        check_ids(&mut self.friendly, 1, m as u64 + 1, "friendly stones")?;
        Ok(())
    }

    pub(super) fn sort_sets(&mut self) {
        self.stones.sort_unstable();
        self.protected.sort_unstable();
        self.friendly.sort_unstable();
    }
}

pub(super) fn check_colors(stones: &[String]) -> Result<()> {
    if stones.iter().any(|color| {
        color.len() != 7
            || !color.starts_with('#')
            || !color[1..].bytes().all(|b| b.is_ascii_hexdigit())
    }) {
        return Err("Go stone colors must use six-digit hex values such as #282929.".into());
    }
    Ok(())
}

pub(super) fn check_ids(ids: &mut Vec<u64>, low: u64, high: u64, label: &str) -> Result<()> {
    if ids.iter().any(|&id| id < low || id >= high) {
        return Err(format!("Invalid {label}."));
    }
    let mut seen = HashSet::new();
    ids.retain(|id| seen.insert(*id));
    Ok(())
}
pub(super) const REVISION: usize = 3;
pub(super) const MAX_LIMIT: u64 = (1 << 53) - 1;

pub(super) fn valid_komi(n: f64) -> bool {
    n >= 0. && n.is_finite()
}

impl Config {
    pub fn info(&self, board: Graph) -> Info {
        let mut info = Info::new(GameId::Go, "Go", board);
        info.version = REVISION;
        info.seats = (1..=self.seat_count)
            .map(|seat| format!("Seat {seat}"))
            .collect();
        info.colors = self.stones.clone();
        info.palette = (1..=self.stones.len())
            .map(|id| MoveOption::new(format!("stone-{id}"), id.to_string()))
            .collect();
        info.features.retained = true;
        info.settings = self.settings(&info.seats);
        info
    }

    // A training recipe declares its rules before any board is generated.
    pub(super) fn rules(mut raw: Value, vertices: Option<usize>) -> Result<Self> {
        let n = raw["seatCount"]
            .as_u64()
            .and_then(|value| usize::try_from(value).ok())
            .filter(|&count| count > 0)
            .ok_or("Go seat count must be a positive integer.")?;
        let m = raw["stones"].as_array().map_or(0, Vec::len);
        if m == 0 {
            return Err("Go needs at least one stone color.".into());
        }
        if n.saturating_mul(m) > 1_000_000 {
            return Err("Too many seat and stone combinations.".into());
        }
        if raw["stoneOwners"].is_null() {
            raw["stoneOwners"] = json!((0..m).map(|i| [i % n]).collect::<Vec<_>>())
        }
        if raw["playerLimits"].is_null() {
            raw["playerLimits"] = json!(vec![vec![Value::Null; n]; m])
        }
        if raw["globalLimits"].is_null() {
            raw["globalLimits"] = json!(vec![Value::Null; m])
        }
        if raw["komi"].is_null() {
            raw["komi"] = json!(vec![0; n])
        }
        if raw["setup"].is_null() {
            raw["setup"] = json!(vec![0; vertices.unwrap_or(0)])
        }
        let mut c: Self =
            serde_json::from_value(raw).map_err(|e| format!("Invalid Go settings. {e}"))?;
        c.program = c
            .cleg
            .as_ref()
            .map(|origin| crate::cleg::program_identity(&origin.source))
            .transpose()?;
        check_colors(&c.stones)?;
        if c.turns.is_empty() {
            return Err("Set up at least one turn.".into());
        }
        for t in &mut c.turns {
            t.validate(n, m)?;
        }
        for row in &mut c.stone_owners {
            check_ids(row, 0, n as u64, "stone owner")?
        }
        if c.stone_owners.len() != m
            || c.global_limits.len() != m
            || c.player_limits.len() != m
            || c.player_limits.iter().any(|r| r.len() != n)
        {
            return Err(
                "Stone owners and placement limits must match the colors and seats.".into(),
            );
        }
        if c.player_limits
            .iter()
            .flatten()
            .chain(&c.global_limits)
            .chain([&c.max_plies])
            .flatten()
            .any(|&x| x > MAX_LIMIT)
        {
            return Err("Placement and ply limits must be nonnegative integers or null.".into());
        }
        if c.komi.len() != n || !c.komi.iter().copied().all(valid_komi) {
            return Err("Each seat needs a nonnegative komi.".into());
        }
        if vertices.is_some_and(|n| c.setup.len() != n) || c.setup.iter().any(|&s| s > m as u64) {
            return Err("Initial stones must match the board and configured colors.".into());
        }
        Ok(c)
    }
    fn settings(&self, seats: &[String]) -> Vec<Setting> {
        let mut settings = vec![];
        let mut add = |label, value: String| settings.push(Setting::new(label, value));
        add(
            "Scoring",
            match self.score_rule {
                Scoring::Stone => "Stones only",
                Scoring::Territoryonly => "Territory only",
                Scoring::Area => "Area",
                Scoring::Territory => "Territory and captures",
            }
            .into(),
        );
        add(
            "Ko",
            match self.ko_rule {
                Ko::Simple => "Simple ko",
                Ko::Situational => "Situational superko",
                Ko::Positional => "Positional superko",
            }
            .into(),
        );
        add(
            "Komi",
            seats
                .iter()
                .zip(&self.komi)
                .map(|(seat, komi)| format!("{seat} +{komi}"))
                .collect::<Vec<_>>()
                .join(", "),
        );
        if self.forced_pass_only {
            add("Passing", "Only when forced".into())
        }
        if self.allow_suicide {
            add("Self-capture", "Allowed".into())
        }
        if let Some(limit) = self.max_plies {
            add("Move limit", limit.to_string())
        }
        settings
    }
}
