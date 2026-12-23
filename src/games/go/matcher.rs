//! Go matching works on the declared program and resolved rules. A raw
//! graph without a program has its own explicit ordered adjacency identity.
#[cfg(all(feature = "training", not(target_arch = "wasm32")))]
mod coverage;

use super::config::{Config, Ko, Scoring, Turn, MAX_LIMIT};
use crate::{
    ai::matching::{Choice, Number},
    cleg::program_identity,
    Id, Result,
};
use serde::{Deserialize, Serialize};
use serde_json::Value;

type Limit = Number<u64, Option<u64>>;
type Adjacency = Vec<Vec<Id>>;

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ModelMatcher {
    cleg: Vec<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    graphs: Vec<Adjacency>,
    stones: Choice<Vec<String>>,
    turns: Vec<Choice<Turn>>,
    stone_owners: Vec<Choice<Vec<u64>>>,
    komi: Vec<Number<f64>>,
    player_limits: Vec<Vec<Limit>>,
    global_limits: Vec<Limit>,
    ko_rule: Choice<Ko>,
    score_rule: Choice<Scoring>,
    forced_pass_only: Choice<bool>,
    allow_suicide: Choice<bool>,
    max_plies: Limit,
    setup: Choice<Vec<u64>>,
}

fn check_limit(limit: &Limit) -> Result<()> {
    limit.validate("placement or ply limit", |n| n <= MAX_LIMIT)
}

fn indexed<M, T>(patterns: &[M], values: &[T], test: impl Fn(&M, &T) -> bool) -> bool {
    patterns.len() == values.len() && patterns.iter().zip(values).all(|(m, v)| test(m, v))
}

impl ModelMatcher {
    pub fn read(value: Value) -> Result<Self> {
        let mut m: Self = serde_json::from_value(value).map_err(|e| e.to_string())?;
        if m.cleg.is_empty() && m.graphs.is_empty() {
            return Err("Declare at least one Cleg program or graph.".into());
        }
        for source in &mut m.cleg {
            *source = program_identity(source)?;
        }
        for graph in &m.graphs {
            if graph.is_empty() {
                return Err("An explicit graph needs at least one vertex.".into());
            }
            for (i, row) in graph.iter().enumerate() {
                if !row.windows(2).all(|w| w[0] < w[1])
                    || row.iter().any(|id| {
                        id.checked(graph.len())
                            .is_none_or(|j| i == j || graph[j].binary_search(&i.into()).is_err())
                    })
                {
                    return Err("Use sorted undirected adjacency lists for explicit graphs.".into());
                }
            }
        }

        // The indexed fields declare the number of seats, colors and turns.
        let seats = m.komi.len();
        let colors = m.global_limits.len();
        if seats == 0
            || colors == 0
            || m.turns.is_empty()
            || m.stone_owners.len() != colors
            || m.player_limits.len() != colors
            || m.player_limits.iter().any(|row| row.len() != seats)
        {
            return Err("Matcher dimensions must agree on seats and stone colors and include at least one turn.".into());
        }
        for turn in &mut m.turns {
            turn.validate("turn", |t| {
                t.validate(seats, colors)?;
                t.sort_sets();
                Ok(())
            })?;
        }
        for owners in &mut m.stone_owners {
            owners.validate("stone owners", |ids| {
                super::config::check_ids(ids, 0, seats as u64, "stone owner")?;
                ids.sort_unstable();
                Ok(())
            })?;
        }
        for k in &m.komi {
            k.validate("komi", super::config::valid_komi)?;
        }
        for limit in m
            .player_limits
            .iter()
            .flatten()
            .chain(&m.global_limits)
            .chain([&m.max_plies])
        {
            check_limit(limit)?;
        }
        m.stones.validate("stones", |palette| {
            if palette.len() != colors {
                return Err("Wrong number of stone colors.".into());
            }
            super::config::check_colors(palette)
        })?;
        m.setup.validate("setup", |cells| {
            if cells.iter().any(|&s| s > colors as u64) {
                return Err("Unknown setup color.".into());
            }
            if cells.iter().all(|&s| s == 0) {
                cells.clear();
            }
            Ok(())
        })?;
        m.ko_rule.validate("koRule", |_| Ok(()))?;
        m.score_rule.validate("scoreRule", |_| Ok(()))?;
        m.forced_pass_only.validate("forcedPassOnly", |_| Ok(()))?;
        m.allow_suicide.validate("allowSuicide", |_| Ok(()))?;
        Ok(m)
    }

    /// A network needs to mark a pending site if any accepted turn can
    /// offer more than one color, even when the first training source cannot.
    pub(super) fn needs_selection(&self) -> bool {
        self.global_limits.len() > 1
            && self.turns.iter().any(|turn| match turn {
                Choice::Any {} => true,
                Choice::OneOf { values } => values.iter().any(|t| t.stones.len() > 1),
            })
    }

    fn matches_board(&self, program: Option<&str>, graph: Option<&Adjacency>) -> bool {
        match program {
            Some(program) => self.cleg.iter().any(|p| p == program),
            None => graph.is_some_and(|g| self.graphs.contains(g)),
        }
    }

    pub fn matches(&self, config: &Config, graph: Option<&Adjacency>) -> bool {
        let c = &config.rules;
        self.matches_board(config.program.as_deref(), graph)
            && self.ko_rule.matches(&c.ko_rule)
            && indexed(&self.komi, &c.komi, |m, &k| m.matches(k))
            && self.stones.matches(&c.stones)
            && self.score_rule.matches(&c.score_rule)
            && self.forced_pass_only.matches(&c.forced_pass_only)
            && self.allow_suicide.matches(&c.allow_suicide)
            && self.max_plies.matches(c.max_plies)
            && indexed(&self.global_limits, &c.global_limits, |m, &n| m.matches(n))
            && indexed(&self.player_limits, &c.player_limits, |row, limits| {
                indexed(row, limits, |m, &n| m.matches(n))
            })
            && indexed(&self.turns, &c.turns, |m, t| {
                let mut t = t.clone();
                t.sort_sets();
                m.matches(&t)
            })
            && indexed(&self.stone_owners, &c.stone_owners, |m, owners| {
                let mut owners = owners.clone();
                owners.sort_unstable();
                m.matches(&owners)
            })
            && match &self.setup {
                Choice::Any {} => true,
                Choice::OneOf { values } => values.iter().any(|v| {
                    if v.is_empty() {
                        c.setup.iter().all(|&s| s == 0)
                    } else {
                        v == &c.setup
                    }
                }),
            }
    }
}
