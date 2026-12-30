//! Go input settings and the global channels shared by graph networks and CNNs.
use super::{
    bits, checked, clamp_scale, reserve_history,
    rule_inputs::{RuleInput, TurnMask},
    score_inputs::{MatrixMask, ScoreInputs, ScoringMask},
    Counts, Encoding, GameConfigMatcher, InputLayout, Result,
};
use crate::go::{
    config::{Ko, Rules, MAX_LIMIT},
    World,
};
use serde::Deserialize;
use serde_json::Value;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct Descriptor {
    // A mixed model records the derived capacity so a trajectory can be
    // re-encoded without retaining the teacher or its matcher.
    capacity: Option<Counts>,
    pub n_bound: u64,
    score_radius: Option<std::num::NonZeroUsize>,
    pub past_occu: Option<u64>,
    pub past_action: Option<u64>,
    #[serde(default)]
    pub include_selection: bool,
    pub seat_exists: Option<Vec<bool>>,
    pub color_exists: Option<Vec<bool>>,
    pub turns: Option<Vec<Option<TurnMask>>>,
    #[serde(default)]
    pub forced_pass_only: bool,
    pub(super) scoring: Option<Vec<Option<ScoringMask>>>,
    pub(super) capture_counts: Option<MatrixMask>,
    player_stone_budget: Option<Vec<Vec<Option<usize>>>>,
    global_stone_budget: Option<Vec<Option<usize>>>,
}

impl Descriptor {
    /// Match the model's range on every board drawn from the generator.
    pub fn score_bins(&self) -> Result<usize> {
        let radius = self
            .score_radius
            .map(|r| r.get())
            .or_else(|| usize::try_from(self.n_bound).ok()?.checked_add(60));
        radius
            .and_then(|r| r.checked_mul(2))
            .ok_or_else(|| "Go score histogram exceeds the supported tensor size.".into())
    }

    pub fn read(options: &serde_json::Map<String, Value>) -> Result<Self> {
        // Serde also decodes structs from positional arrays. Require named
        // fields so these masks never depend on Rust field order.
        for field in ["scoring", "turns"] {
            if let Some(i) = options
                .get(field)
                .and_then(Value::as_array)
                .and_then(|items| items.iter().position(|v| !v.is_null() && !v.is_object()))
            {
                return Err(format!(
                    "Go encoderOptions.{field}[{i}] must be an object or null."
                ));
            }
        }
        if options
            .get("capacity")
            .is_some_and(|v| v.as_object().is_none_or(|o| o.len() != 3))
        {
            return Err("Go encoderOptions.capacity must be a counts object.".into());
        }
        serde_json::from_value(Value::Object(options.clone()))
            .map_err(|e| format!("Invalid Go input descriptor: {e}"))
    }

    pub fn resolve(
        required: Counts,
        selection: bool,
        encoding: &mut Encoding<'_>,
    ) -> Result<(Self, Counts)> {
        let options = &mut encoding.options;
        let (declared, selection) = if let Some(GameConfigMatcher::Go(m)) = encoding.matcher {
            let capacity = m.capacity()?;
            if m.has_multiple_shapes() {
                options
                    .entry("capacity")
                    .or_insert_with(|| serde_json::json!(capacity));
            }
            (Some(capacity), m.needs_selection())
        } else {
            (None, selection)
        };
        if selection && encoding.expected_inputs.is_none() {
            options.entry("includeSelection").or_insert(true.into());
        }
        if encoding.expected_inputs.is_none() && !options.contains_key("nBound") {
            let n = match encoding.grid {
                Some(grid) => grid.shape()?.cells,
                None => encoding
                    .vertices
                    .ok_or("Set --n-bound (encoderOptions.nBound) for a resampled graph.")?,
            };
            options.insert("nBound".into(), n.into());
        }
        let input = Self::read(options)?;
        let capacity = input.capacity.or(declared).unwrap_or(required);
        if declared.is_some_and(|counts| capacity != counts) {
            return Err("Go encoder capacity disagrees with gameConfigMatcher.".into());
        }
        if declared.is_none() && input.capacity.is_some() {
            // Standalone replay can supply a capacity without a matcher.
            // Each maximum must be possible, even if their product isn't.
            Counts {
                colors: 1,
                ..capacity
            }
            .validate()?;
            Counts {
                seats: 1,
                ..capacity
            }
            .validate()?;
        }
        if !required.fits(capacity) {
            return Err("Go rules exceed the model's seatCount, colorCount or turnCount.".into());
        }
        if input.n_bound == 0 || input.past_occu == Some(0) || input.past_action == Some(0) {
            return Err("Go nBound, pastOccu and pastAction must be positive integers.".into());
        }
        if selection && !input.include_selection {
            return Err(
                "A Go model supporting multi-color turns needs the selected site input.".into(),
            );
        }
        if let Some(n) = encoding.vertices {
            if n as u64 > input.n_bound {
                return Err(format!(
                    "Board has {n} vertices, exceeding model nBound {}.",
                    input.n_bound
                ));
            }
        }
        Ok((input, capacity))
    }
}

struct Budget {
    color: usize,
    player: Option<usize>,
    limit: Option<u64>,
    width: usize,
}

pub(super) struct Context {
    capacity: Counts,
    rules: Vec<RuleInput>,
    base: Vec<f32>,
    scores: ScoreInputs,
    budgets: Vec<Budget>,
    action_start: usize,
    extra_count: usize,
    width: usize,
}

const KO_CHANNELS: [(Ko, &str); 3] = [
    (Ko::Simple, "simple"),
    (Ko::Positional, "positional"),
    (Ko::Situational, "situational"),
];

/// Use KataGo's 20-point scale for both declared ranges and actual inputs.
fn komi_channel(komi: f64) -> Option<f32> {
    let value = (komi / 20.) as f32;
    value.is_finite().then_some(value)
}

impl Context {
    #[cfg(all(feature = "training", not(target_arch = "wasm32")))]
    pub fn check_source(&self, rules: &crate::go::generator::RuleGenerator) -> Result<()> {
        for row in rules.komi.alternatives() {
            for (seat, komi) in row.iter().enumerate() {
                if !komi.within(|n| komi_channel(n).is_some()) {
                    return Err(format!(
                        "Generated komi[{seat}] exceeds the neural input range."
                    ));
                }
            }
        }
        self.scores.check_source(rules)
    }

    /// Append the game constants in the same order as the channel names.
    pub fn bind(&mut self, config: &Rules) -> Result<()> {
        for budget in &mut self.budgets {
            budget.limit = match budget.player {
                Some(seat) => config
                    .player_limits
                    .get(budget.color)
                    .and_then(|row| row.get(seat)),
                None => config.global_limits.get(budget.color),
            }
            .copied()
            .flatten();
        }
        let komi_end = self.base.len() + self.capacity.seats;
        for (seat, &komi) in config.komi.iter().enumerate() {
            let value = komi_channel(komi)
                .ok_or_else(|| format!("Komi for seat {seat} exceeds the neural input range."))?;
            self.base.push(value);
        }
        self.base.resize(komi_end, 0.);
        for (rule, _) in KO_CHANNELS {
            self.base.push(f32::from(config.ko_rule == rule));
        }
        self.base.push(f32::from(config.allow_suicide));
        self.base.extend(
            self.rules
                .drain(..)
                .map(|input| f32::from(input.value(config))),
        );
        self.scores.bind(config, &mut self.base)
    }

    pub fn new(
        c: Counts,
        input: &Descriptor,
        extras: &[String],
        expected: Option<&InputLayout>,
    ) -> Result<(Self, Vec<String>)> {
        let turns = c.turns;
        // A wildcard schedule can declare a large count with no turn array.
        let width = turns
            .checked_mul(2)
            .and_then(|n| n.checked_add(c.seats + KO_CHANNELS.len() + 2))
            .ok_or("Go global layout is too large.")?;
        if expected.is_some_and(|inputs| width > inputs.global.len()) {
            return Err("Go encoder options disagree with the model's input layout.".into());
        }
        let mut names = Vec::new();
        names
            .try_reserve_exact(width)
            .map_err(|_| "Go global layout is too large.")?;
        names.extend((0..turns).map(|i| format!("turn.{i}")));
        names.extend((0..=turns).map(|i| format!("consecutivePasses.{i}")));

        let dynamic = names.len();
        names.extend((0..c.seats).map(|seat| format!("komi.{seat}")));
        names.extend(KO_CHANNELS.iter().map(|(_, name)| format!("koRule.{name}")));
        names.push("allowSuicide".into());
        let rules = RuleInput::select(c, input, &mut names)?;
        let scores = ScoreInputs::new(c, input, &mut names)?;
        let mut base = Vec::with_capacity(names.len());
        base.resize(dynamic, 0.);

        let mut budgets = Vec::new();
        let mut add = |color, player, width: Option<usize>| -> Result<()> {
            if let Some(width) = width {
                if width > bits(MAX_LIMIT) {
                    return Err("Invalid Go placement budget width.".into());
                }
                let prefix = match player {
                    Some(s) => format!("playerStoneBudget.{}.{s}", color + 1),
                    None => format!("globalStoneBudget.{}", color + 1),
                };
                names.push(format!("{prefix}.limited"));
                names.extend((0..width).map(|k| format!("{prefix}.{k}")));
                budgets.push(Budget {
                    color,
                    player,
                    limit: None,
                    width,
                });
            }
            Ok(())
        };

        let rows = checked(&input.player_stone_budget, c.colors, "playerStoneBudget")?;
        for (i, row) in rows.iter().enumerate() {
            if row.len() != c.seats {
                return Err(format!(
                    "Go encoderOptions.playerStoneBudget[{i}] needs {} entries.",
                    c.seats
                ));
            }
            for (s, &width) in row.iter().enumerate() {
                add(i, Some(s), width)?;
            }
        }
        let global = checked(&input.global_stone_budget, c.colors, "globalStoneBudget")?;
        for (i, &width) in global.iter().enumerate() {
            add(i, None, width)?;
        }
        let action_start = names.len();
        let depth = input.past_action.unwrap_or(0);
        let additional = depth.checked_mul(extras.len() as u64);
        reserve_history(&mut names, additional, expected.map(|i| i.global.len()))?;
        for k in 1..=depth {
            names.extend(extras.iter().map(|extra| format!("pastAction.{k}.{extra}")));
        }
        Ok((
            Self {
                capacity: c,
                rules,
                base,
                scores,
                budgets,
                action_start,
                extra_count: extras.len(),
                width: names.len(),
            },
            names,
        ))
    }

    pub fn action_blocks<'a>(&self, values: &'a mut [f32]) -> impl Iterator<Item = &'a mut [f32]> {
        values[self.action_start..].chunks_exact_mut(self.extra_count)
    }

    pub fn encode(&self, world: &World, turn: usize) -> Vec<f32> {
        let mut values = Vec::with_capacity(self.width);
        values.extend_from_slice(&self.base);
        values[turn] = 1.;
        values[self.capacity.turns + world.passes] = 1.;
        self.scores.encode(&world.captures, &mut values);
        for b in &self.budgets {
            let Some(limit) = b.limit else {
                values.resize(values.len() + b.width + 1, 0.);
                continue;
            };
            values.push(1.);
            let used = match b.player {
                Some(s) => world.placements[b.color][s],
                None => world.totals[b.color],
            };
            values.extend(clamp_scale(limit - used, b.width));
        }
        values.resize(self.width, 0.);
        values
    }
}
