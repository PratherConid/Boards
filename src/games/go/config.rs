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

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Config {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub cleg: Option<crate::cleg::Origin>,
    #[serde(skip)]
    pub program: Option<String>,
    #[serde(flatten)]
    pub rules: Rules,
}

/// Concrete rules after resolving any self-play choices.
#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Rules {
    pub seat_count: usize,
    pub stones: Vec<String>,
    pub turns: Vec<Turn>,
    pub komi: Vec<f64>,
    #[serde(default)]
    pub ko_rule: Ko,
    pub stone_owners: Vec<Vec<u64>>,
    pub player_limits: Vec<Vec<Option<u64>>>,
    pub global_limits: Vec<Option<u64>>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub setup: Vec<u64>,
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
    pub(super) fn read(mut raw: Value, vertices: usize) -> Result<Self> {
        let colors = raw["stones"].as_array().map_or(0, Vec::len);
        let n = Rules::defaults(&mut raw, colors, Some(vertices))?;
        if raw["komi"].is_null() {
            raw["komi"] = json!(vec![0; n]);
        }
        let mut c: Self =
            serde_json::from_value(raw).map_err(|e| format!("Invalid Go settings. {e}"))?;
        c.program = c
            .cleg
            .as_ref()
            .map(|origin| crate::cleg::program_identity(&origin.source))
            .transpose()?;
        Ok(c)
    }

    pub(super) fn validate(&mut self, vertices: usize) -> Result<()> {
        self.rules.validate(vertices)?;
        if self.rules.komi.len() != self.rules.seat_count
            || !self.rules.komi.iter().copied().all(valid_komi)
        {
            return Err("Each seat needs a nonnegative komi.".into());
        }
        Ok(())
    }

    pub fn info(&self, board: Graph) -> Info {
        let mut info = Info::new(GameId::Go, "Go", board);
        info.version = REVISION;
        info.seats = (1..=self.rules.seat_count)
            .map(|seat| format!("Seat {seat}"))
            .collect();
        info.colors = self.rules.stones.clone();
        info.palette = (1..=self.rules.stones.len())
            .map(|id| MoveOption::new(format!("stone-{id}"), id.to_string()))
            .collect();
        info.features.retained = true;
        info.settings = self.settings(&info.seats);
        info
    }
}

impl Rules {
    // For a resampled board the empty opening expands once its size is known.
    pub(super) fn defaults(raw: &mut Value, m: usize, vertices: Option<usize>) -> Result<usize> {
        let n = raw["seatCount"]
            .as_u64()
            .and_then(|value| usize::try_from(value).ok())
            .filter(|&count| count > 0)
            .ok_or("Go seat count must be a positive integer.")?;
        Self::check_counts(n, m)?;
        if raw["stoneOwners"].is_null() {
            raw["stoneOwners"] = json!(Self::owners(n, m));
        }
        if raw["playerLimits"].is_null() {
            raw["playerLimits"] = json!(vec![vec![Value::Null; n]; m])
        }
        if raw["globalLimits"].is_null() {
            raw["globalLimits"] = json!(vec![Value::Null; m])
        }
        if raw["setup"].is_null() {
            raw["setup"] = json!(vec![0; vertices.unwrap_or(0)])
        }
        Ok(n)
    }

    fn owners(n: usize, colors: usize) -> Vec<Vec<u64>> {
        (0..colors).map(|i| vec![(i % n) as u64]).collect()
    }

    fn check_counts(n: usize, m: usize) -> Result<()> {
        if n == 0 {
            return Err("Go seat count must be a positive integer.".into());
        }
        if m == 0 {
            return Err("Go needs at least one stone color.".into());
        }
        if n.saturating_mul(m) > 1_000_000 {
            return Err("Too many seat and stone combinations.".into());
        }
        Ok(())
    }

    /// One color per seat in cyclic order. Quantum Go uses this ordinary
    /// Go position underneath its entangled groups.
    pub(super) fn alternating(vertices: usize, stones: Vec<String>, komi: Vec<f64>) -> Self {
        let n = stones.len();
        Self {
            seat_count: n,
            stones,
            komi,
            turns: (0..n)
                .map(|player| Turn {
                    player: player.into(),
                    stones: vec![player as u64 + 1],
                    protected: vec![],
                    friendly: vec![],
                })
                .collect(),
            stone_owners: Self::owners(n, n),
            player_limits: vec![vec![None; n]; n],
            global_limits: vec![None; n],
            setup: vec![0; vertices],
            ko_rule: Ko::default(),
            score_rule: Scoring::default(),
            forced_pass_only: false,
            allow_suicide: false,
            max_plies: None,
        }
    }

    fn validate(&mut self, vertices: usize) -> Result<()> {
        let n = self.seat_count;
        let m = self.stones.len();
        Self::check_counts(n, m)?;
        check_colors(&self.stones)?;
        if self.turns.is_empty() {
            return Err("Set up at least one turn.".into());
        }
        for t in &mut self.turns {
            t.validate(n, m)?;
        }
        for row in &mut self.stone_owners {
            check_ids(row, 0, n as u64, "stone owner")?
        }
        if self.stone_owners.len() != m
            || self.global_limits.len() != m
            || self.player_limits.len() != m
            || self.player_limits.iter().any(|r| r.len() != n)
        {
            return Err(
                "Stone owners and placement limits must match the colors and seats.".into(),
            );
        }
        if self
            .player_limits
            .iter()
            .flatten()
            .chain(&self.global_limits)
            .chain([&self.max_plies])
            .flatten()
            .any(|&x| x > MAX_LIMIT)
        {
            return Err("Placement and ply limits must be nonnegative integers or null.".into());
        }
        if self.setup.len() != vertices || self.setup.iter().any(|&s| s > m as u64) {
            return Err("Initial stones must match the board and configured colors.".into());
        }
        Ok(())
    }
}

impl Config {
    fn settings(&self, seats: &[String]) -> Vec<Setting> {
        let mut settings = vec![];
        let mut add = |label, value: String| settings.push(Setting::new(label, value));
        add(
            "Scoring",
            match self.rules.score_rule {
                Scoring::Stone => "Stones only",
                Scoring::Territoryonly => "Territory only",
                Scoring::Area => "Area",
                Scoring::Territory => "Territory and captures",
            }
            .into(),
        );
        add(
            "Ko",
            match self.rules.ko_rule {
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
                .zip(&self.rules.komi)
                .map(|(seat, komi)| format!("{seat} +{komi}"))
                .collect::<Vec<_>>()
                .join(", "),
        );
        if self.rules.forced_pass_only {
            add("Passing", "Only when forced".into())
        }
        if self.rules.allow_suicide {
            add("Self-capture", "Allowed".into())
        }
        if let Some(limit) = self.rules.max_plies {
            add("Move limit", limit.to_string())
        }
        settings
    }
}
