//! Go input settings and the global channels shared by graph networks and CNNs.
use super::{bits, clamp_scale, reserve_history, Encoding, GameConfigMatcher, InputLayout, Result};
use crate::go::{
    config::{Config, Ko, MAX_LIMIT},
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
    pub fn resolve(c: &Config, encoding: &mut Encoding<'_>) -> Result<Self> {
        let selection = match encoding.matcher {
            Some(GameConfigMatcher::Go(m)) => m.needs_selection(),
            _ => c.turns.iter().any(|t| t.stones.len() > 1),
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

impl Context {
    pub fn new(
        c: &Config,
        input: &Descriptor,
        extras: &[String],
        expected: Option<&InputLayout>,
    ) -> Result<(Self, Vec<String>)> {
        let turns = c.turns.len();
        let mut names: Vec<_> = (0..turns).map(|i| format!("turn.{i}")).collect();
        names.extend((0..=turns).map(|i| format!("consecutivePasses.{i}")));

        // Bind rule values once per game. Komi uses KataGo's 20-point scale
        // in absolute seat order, matching Go's multiplayer value head.
        let mut base = vec![0.; names.len()];
        for (seat, &komi) in c.komi.iter().enumerate() {
            let value = (komi / 20.) as f32;
            if !value.is_finite() {
                return Err(format!(
                    "Komi for seat {seat} exceeds the neural input range."
                ));
            }
            names.push(format!("komi.{seat}"));
            base.push(value);
        }
        for (rule, name) in [
            (Ko::Simple, "koRule.simple"),
            (Ko::Positional, "koRule.positional"),
            (Ko::Situational, "koRule.situational"),
        ] {
            names.push(name.into());
            base.push(f32::from(c.ko_rule == rule));
        }

        let mut budgets = Vec::new();
        let mut add = |color, player, limit: Option<u64>, width: Option<usize>| -> Result<()> {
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
                    limit,
                    width,
                });
            }
            Ok(())
        };

        let mismatch = "The saved Go budget layout does not match the number of colors and seats.";
        match &input.player_stone_budget {
            Some(rows) if rows.len() == c.stones.len() => {
                for (i, row) in rows.iter().enumerate() {
                    if row.len() != c.seat_count {
                        return Err(mismatch.into());
                    }
                    for (s, &width) in row.iter().enumerate() {
                        add(i, Some(s), c.player_limits[i][s], width)?;
                    }
                }
            }
            None => {}
            _ => return Err(mismatch.into()),
        }
        match &input.global_stone_budget {
            Some(row) if row.len() == c.stones.len() => {
                for (i, &width) in row.iter().enumerate() {
                    add(i, None, c.global_limits[i], width)?;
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
