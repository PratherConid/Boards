use super::scoring::Scoring;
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
#[cfg_attr(
    feature = "view-types",
    derive(ts_rs::TS, strum::VariantArray, Eq, PartialOrd, Ord),
    ts(rename = "KoRule")
)]
pub enum Ko {
    Simple,
    Positional,
    #[default]
    Situational,
}

#[derive(Clone)]
pub struct Config {
    pub cleg: crate::cleg::Origin,
    pub program: String,
    pub rules: Rules,
}

/// Shared by resolved rules, generator templates and model predicates.
#[derive(Clone, Copy, PartialEq, Serialize, Deserialize, Debug)]
pub(super) struct Counts {
    #[serde(rename = "seatCount")]
    pub seats: usize,
    #[serde(rename = "colorCount")]
    pub colors: usize,
    #[serde(rename = "turnCount")]
    pub turns: usize,
}

impl Counts {
    /// Neural capacity can combine maxima from different rulesets. It need
    /// not itself describe an allowed game or a valid scoring matrix.
    pub fn capacity(alternatives: impl Iterator<Item = Self>) -> Result<Self> {
        alternatives
            .reduce(|a, b| Self {
                seats: a.seats.max(b.seats),
                colors: a.colors.max(b.colors),
                turns: a.turns.max(b.turns),
            })
            .ok_or_else(|| "Go rules must declare seatCount, colorCount and turnCount.".into())
    }

    pub fn fits(self, capacity: Self) -> bool {
        self.seats <= capacity.seats
            && self.colors <= capacity.colors
            && self.turns <= capacity.turns
    }

    pub fn validate(self) -> Result<()> {
        if self.seats == 0 {
            return Err("Go seat count must be a positive integer.".into());
        }
        if self.colors == 0 {
            return Err("Go needs at least one stone color.".into());
        }
        // Capture coefficients require a seat-by-seat matrix per color.
        if self.seats > 1_000_000 / self.seats / self.colors {
            return Err("Too many seat and stone combinations.".into());
        }
        if self.turns == 0 {
            return Err("Set up at least one turn.".into());
        }
        Ok(())
    }
}

/// Concrete rules after resolving any self-play choices.
#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Rules {
    #[serde(flatten)]
    pub(super) counts: Counts,
    pub stones: Vec<String>,
    pub turns: Vec<Turn>,
    pub komi: Vec<f64>,
    #[serde(default)]
    pub ko_rule: Ko,
    pub scoring: Vec<Scoring>,
    pub player_limits: Vec<Vec<Option<u64>>>,
    pub global_limits: Vec<Option<u64>>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub setup: Vec<u64>,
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
pub(super) const REVISION: usize = 4;
pub(super) const MAX_LIMIT: u64 = (1 << 53) - 1;

pub(super) fn valid_komi(n: f64) -> bool {
    n >= 0. && n.is_finite()
}

impl Config {
    pub(super) fn read(mut raw: Value, vertices: usize) -> Result<Self> {
        let fields = raw.as_object_mut().ok_or("Expected Go rules.")?;
        let origin = fields
            .remove("cleg")
            .ok_or("Go needs a Cleg board program.")?;
        let cleg: crate::cleg::Origin =
            serde_json::from_value(origin).map_err(|e| format!("Invalid Go Cleg program. {e}"))?;
        let program = crate::cleg::program_identity(&cleg.source)?;

        // A concrete board editor already supplies both lists. Only
        // generators and matchers need to declare their lengths up front.
        for (name, list) in [("colorCount", "stones"), ("turnCount", "turns")] {
            let len = fields
                .get(list)
                .and_then(Value::as_array)
                .map_or(0, Vec::len);
            fields.entry(name).or_insert(len.into());
        }
        let n = Rules::defaults(&mut raw, Some(vertices))?.seats;
        if raw["komi"].is_null() {
            raw["komi"] = json!(vec![0; n]);
        }
        let rules = serde_json::from_value(raw).map_err(|e| format!("Invalid Go settings. {e}"))?;
        Ok(Self {
            cleg,
            program,
            rules,
        })
    }
}

impl Rules {
    pub(super) fn info(&self, board: Graph) -> Info {
        let mut info = Info::new(GameId::Go, "Go", board);
        info.version = REVISION;
        info.seats = (1..=self.counts.seats)
            .map(|seat| format!("Seat {seat}"))
            .collect();
        info.colors = self.stones.clone();
        info.palette = (1..=self.counts.colors)
            .map(|id| MoveOption::new(format!("stone-{id}"), id.to_string()))
            .collect();
        info.features.retained = true;
        info.settings = self.settings(&info.seats);
        info
    }

    // For a resampled board the empty opening expands once its size is known.
    pub(super) fn defaults(raw: &mut Value, vertices: Option<usize>) -> Result<Counts> {
        let counts = Counts::deserialize(&*raw).map_err(|e| {
            format!("Expected positive integer seatCount, colorCount and turnCount. {e}")
        })?;
        counts.validate()?;
        let (n, m) = (counts.seats, counts.colors);
        if raw["playerLimits"].is_null() {
            raw["playerLimits"] = json!(vec![vec![Value::Null; n]; m])
        }
        if raw["globalLimits"].is_null() {
            raw["globalLimits"] = json!(vec![Value::Null; m])
        }
        if raw["setup"].is_null() {
            raw["setup"] = json!(vec![0; vertices.unwrap_or(0)])
        }
        Ok(counts)
    }

    /// One color per seat in cyclic order. Quantum Go uses this ordinary
    /// Go position underneath its entangled groups.
    pub(super) fn alternating(vertices: usize, stones: Vec<String>, komi: Vec<f64>) -> Self {
        let n = stones.len();
        Self {
            counts: Counts {
                seats: n,
                colors: n,
                turns: n,
            },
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
            scoring: Scoring::area(n),
            player_limits: vec![vec![None; n]; n],
            global_limits: vec![None; n],
            setup: vec![0; vertices],
            ko_rule: Ko::default(),
            forced_pass_only: false,
            allow_suicide: false,
            max_plies: None,
        }
    }

    pub(super) fn validate(&mut self, vertices: usize) -> Result<()> {
        self.counts.validate()?;
        let Counts {
            seats: n,
            colors: m,
            turns,
        } = self.counts;
        if self.stones.len() != m || self.turns.len() != turns {
            return Err("Go colorCount and turnCount must match stones and turns.".into());
        }
        if self.komi.len() != n || !self.komi.iter().copied().all(valid_komi) {
            return Err("Each seat needs a nonnegative komi.".into());
        }
        check_colors(&self.stones)?;
        for t in &mut self.turns {
            t.validate(n, m)?;
        }
        if self.scoring.len() != m
            || self.global_limits.len() != m
            || self.player_limits.len() != m
            || self.player_limits.iter().any(|r| r.len() != n)
        {
            return Err("Scoring and placement limits must match the colors and seats.".into());
        }
        for scoring in &self.scoring {
            scoring.validate(n)?;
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

    fn settings(&self, seats: &[String]) -> Vec<Setting> {
        let mut settings = vec![];
        let mut add = |label, value: String| settings.push(Setting::new(label, value));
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
