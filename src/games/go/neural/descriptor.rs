//! Go input settings and the global channels shared by graph networks and CNNs.
use super::{
    bits, clamp_scale, reserve_history, Encoding, GameConfigMatcher, InputLayout, Result, Shape,
};
use crate::go::{
    config::{Ko, Rules, Scoring, MAX_LIMIT},
    World,
};
use serde::Deserialize;
use serde_json::Value;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct Descriptor {
    pub n_bound: u64,
    pub past_occu: Option<u64>,
    pub past_action: Option<u64>,
    #[serde(default)]
    pub include_selection: bool,
    player_stone_budget: Option<Vec<Vec<Option<usize>>>>,
    global_stone_budget: Option<Vec<Option<usize>>>,
}

impl Descriptor {
    pub fn resolve(c: Shape, encoding: &mut Encoding<'_>) -> Result<Self> {
        let selection = match encoding.matcher {
            Some(GameConfigMatcher::Go(m)) => m.needs_selection(),
            _ => c.selection,
        };
        let options = &mut encoding.options;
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
        let input: Self = serde_json::from_value(Value::Object(options.clone()))
            .map_err(|e| format!("Invalid Go input descriptor: {e}"))?;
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
        Ok(input)
    }
}

struct Budget {
    color: usize,
    player: Option<usize>,
    limit: Option<u64>,
    width: usize,
}

pub(super) struct Context {
    turns: usize,
    base: Vec<f32>,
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
const SCORE_CHANNELS: [(Scoring, &str); 4] = [
    (Scoring::Stone, "stone"),
    (Scoring::Territoryonly, "territoryonly"),
    (Scoring::Area, "area"),
    (Scoring::Territory, "territory"),
];

impl Context {
    /// Append the game constants in the same order as the channel names.
    pub fn bind(&mut self, config: &Rules) -> Result<()> {
        for budget in &mut self.budgets {
            budget.limit = match budget.player {
                Some(seat) => config.player_limits[budget.color][seat],
                None => config.global_limits[budget.color],
            };
        }
        for (seat, &komi) in config.komi.iter().enumerate() {
            let value = super::komi_channel(komi)
                .ok_or_else(|| format!("Komi for seat {seat} exceeds the neural input range."))?;
            self.base.push(value);
        }
        for (rule, _) in KO_CHANNELS {
            self.base.push(f32::from(config.ko_rule == rule));
        }
        for (rule, _) in SCORE_CHANNELS {
            self.base.push(f32::from(config.score_rule == rule));
        }
        self.base.push(f32::from(config.allow_suicide));
        Ok(())
    }

    pub fn new(
        c: Shape,
        input: &Descriptor,
        extras: &[String],
        expected: Option<&InputLayout>,
    ) -> Result<(Self, Vec<String>)> {
        let turns = c.turns;
        let mut names: Vec<_> = (0..turns).map(|i| format!("turn.{i}")).collect();
        names.extend((0..=turns).map(|i| format!("consecutivePasses.{i}")));

        let dynamic = names.len();
        names.extend((0..c.seats).map(|seat| format!("komi.{seat}")));
        names.extend(KO_CHANNELS.iter().map(|(_, name)| format!("koRule.{name}")));
        names.extend(
            SCORE_CHANNELS
                .iter()
                .map(|(_, name)| format!("scoreRule.{name}")),
        );
        names.push("allowSuicide".into());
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

        let mismatch = "The saved Go budget layout does not match the number of colors and seats.";
        match &input.player_stone_budget {
            Some(rows) if rows.len() == c.colors => {
                for (i, row) in rows.iter().enumerate() {
                    if row.len() != c.seats {
                        return Err(mismatch.into());
                    }
                    for (s, &width) in row.iter().enumerate() {
                        add(i, Some(s), width)?;
                    }
                }
            }
            None => {}
            _ => return Err(mismatch.into()),
        }
        match &input.global_stone_budget {
            Some(row) if row.len() == c.colors => {
                for (i, &width) in row.iter().enumerate() {
                    add(i, None, width)?;
                }
            }
            None => {}
            _ => return Err(mismatch.into()),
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
                turns,
                base,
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

    pub fn encode(&self, world: &World, ply: usize) -> Vec<f32> {
        let mut values = Vec::with_capacity(self.width);
        values.extend_from_slice(&self.base);
        values[ply % self.turns] = 1.;
        values[self.turns + world.passes] = 1.;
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
