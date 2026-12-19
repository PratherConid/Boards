//! Input widths are chosen once from the training configuration. A matching
//! game can have different numeric limits. Its remaining counts are encoded
//! with the stored widths, exactly as in Goes' input descriptor.
use super::{bits, clamp_scale, Encoding, Result};
use crate::go::{
    config::{Config, MAX_LIMIT},
    World,
};
use serde::Deserialize;
use serde_json::{json, Value};

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct Descriptor {
    pub n_bound: u64,
    pub past_occu: Option<u64>,
    player_stone_budget: Option<Vec<Vec<usize>>>,
    global_stone_budget: Option<Vec<usize>>,
}

fn widths(row: &[Option<u64>]) -> Vec<usize> {
    row.iter().map(|n| bits(n.unwrap_or(0))).collect()
}

impl Descriptor {
    pub fn resolve(c: &Config, encoding: &mut Encoding<'_>) -> Result<Self> {
        let options = &mut encoding.options;
        if encoding.expected_layout.is_none() {
            if !options.contains_key("nBound") {
                let n = match encoding.grid {
                    Some(grid) => grid.shape()?.cells,
                    None => encoding
                        .vertices
                        .ok_or("Set --n-bound (encoderOptions.nBound) for a resampled graph.")?,
                };
                options.insert("nBound".into(), n.into());
            }
            if c.player_limits.iter().flatten().any(Option::is_some) {
                options.entry("playerStoneBudget").or_insert_with(|| {
                    json!(c
                        .player_limits
                        .iter()
                        .map(|row| widths(row))
                        .collect::<Vec<_>>())
                });
            }
            if c.global_limits.iter().any(Option::is_some) {
                options
                    .entry("globalStoneBudget")
                    .or_insert_with(|| json!(widths(&c.global_limits)));
            }
        }
        let input: Self = serde_json::from_value(Value::Object(options.clone()))
            .map_err(|e| format!("Invalid Go input descriptor: {e}"))?;
        if input.n_bound == 0 || input.past_occu == Some(0) {
            return Err("Go nBound and pastOccu must be positive integers.".into());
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
    limit: u64,
    width: usize,
}

pub(super) struct Context {
    turns: usize,
    budgets: Vec<Budget>,
    width: usize,
}

impl Context {
    pub fn new(c: &Config, input: &Descriptor) -> Result<(Self, Vec<String>)> {
        let turns = c.turns.len();
        let mut names: Vec<_> = (0..turns).map(|i| format!("turn.{i}")).collect();
        names.extend((0..=turns).map(|i| format!("consecutivePasses.{i}")));
        let mut budgets = Vec::new();
        let mut add = |color, player, limit: Option<u64>, width: usize| -> Result<()> {
            // The config accepts limits up to 2^53 - 1. Zero is a finite
            // limit with a zero-width block in Goes.
            if width > bits(MAX_LIMIT) || (limit.is_none() && width != 0) {
                return Err("Invalid Go placement budget width.".into());
            }
            if let Some(limit) = limit {
                let prefix = match player {
                    Some(s) => format!("playerStoneBudget.{}.{s}", color + 1),
                    None => format!("globalStoneBudget.{}", color + 1),
                };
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

        let mismatch = "The saved Go budget layout does not match these limits.";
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
            None if c.player_limits.iter().flatten().all(Option::is_none) => {}
            _ => return Err(mismatch.into()),
        }
        match &input.global_stone_budget {
            Some(row) if row.len() == c.stones.len() => {
                for (i, &width) in row.iter().enumerate() {
                    add(i, None, c.global_limits[i], width)?;
                }
            }
            None if c.global_limits.iter().all(Option::is_none) => {}
            _ => return Err(mismatch.into()),
        }
        Ok((
            Self {
                turns,
                budgets,
                width: names.len(),
            },
            names,
        ))
    }

    pub fn encode(&self, world: &World, ply: usize) -> Vec<f32> {
        let mut values = Vec::with_capacity(self.width);
        values.resize(2 * self.turns + 1, 0.);
        values[ply % self.turns] = 1.;
        values[self.turns + world.passes] = 1.;
        for b in &self.budgets {
            let used = match b.player {
                Some(s) => world.placements[b.color][s],
                None => world.totals[b.color],
            };
            values.extend(clamp_scale(b.limit - used, b.width));
        }
        values
    }
}
