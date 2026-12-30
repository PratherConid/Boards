//! Model discovery checks declared board identity and the resolved rules.
//! Only training declarations can run a program to enumerate identities.
#[cfg(all(feature = "training", not(target_arch = "wasm32")))]
mod coverage;
#[cfg(all(feature = "training", not(target_arch = "wasm32")))]
mod declaration;
mod fields;

use self::fields::{ScoringMatcher, TurnMatcher};
use super::config::{check_colors, valid_komi, Counts, Ko, Rules, MAX_LIMIT};
use crate::{
    ai::matching::{Choice, ChoiceVec, Number},
    cleg::program_identity,
    Result,
};
use serde::{Deserialize, Serialize};
use serde_json::Value;

type Limit = Number<u64, Option<u64>>;

#[derive(Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Matcher<B> {
    board: B,
    rules: Choice<RuleMatcher>,
}

pub type ModelMatcher = Matcher<BoardMatcher>;

#[derive(Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct BoardMatcher {
    cleg: Vec<String>,
}

impl BoardMatcher {
    fn normalize(sources: &mut [String], field: &str) -> Result<()> {
        for (i, source) in sources.iter_mut().enumerate() {
            *source = program_identity(source).map_err(|e| format!("board.{field}[{i}]: {e}"))?;
        }
        Ok(())
    }

    fn matches(&self, program: &str) -> bool {
        self.cleg.iter().any(|p| p == program)
    }
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct RuleMatcher {
    #[serde(flatten)]
    counts: Counts,
    stones: ChoiceVec<Choice<String>>,
    turns: ChoiceVec<Choice<TurnMatcher>>,
    scoring: ChoiceVec<Choice<ScoringMatcher>>,
    komi: ChoiceVec<Number<f64>>,
    player_limits: ChoiceVec<ChoiceVec<Limit>>,
    global_limits: ChoiceVec<Limit>,
    ko_rule: Choice<Ko>,
    forced_pass_only: Choice<bool>,
    allow_suicide: Choice<bool>,
    max_plies: Limit,
    setup: ChoiceVec<Number<u64>>,
}

impl RuleMatcher {
    fn validate(&mut self) -> Result<()> {
        self.counts.validate()?;
        let Counts {
            seats,
            colors,
            turns,
        } = self.counts;
        self.stones.validate_vec("stones", colors, |color| {
            color.validate("color", |v| check_colors(std::slice::from_ref(v)))
        })?;
        self.turns.validate_vec("turns", turns, |turn| {
            turn.validate("turn", |t| t.validate(self.counts))
        })?;
        self.scoring.validate_vec("scoring", colors, |color| {
            color.validate("scoring", |weights| weights.validate(seats))
        })?;
        self.komi
            .validate_vec("komi", seats, |k| k.validate("komi", valid_komi))?;
        let limit = |m: &mut Limit| m.validate("placement or ply limit", |n| n <= MAX_LIMIT);
        self.player_limits
            .validate_vec("playerLimits", colors, |row| {
                row.validate_vec("playerLimits row", seats, limit)
            })?;
        self.global_limits
            .validate_vec("globalLimits", colors, limit)?;
        limit(&mut self.max_plies)?;
        self.setup.validate("setup", |row| {
            row.iter()
                .try_for_each(|id| id.validate("setup color", |n| n <= colors as u64))
        })?;
        self.ko_rule.validate("koRule", |_| Ok(()))?;
        self.forced_pass_only
            .validate("forcedPassOnly", |_| Ok(()))?;
        self.allow_suicide.validate("allowSuicide", |_| Ok(()))
    }

    fn needs_selection(&self) -> bool {
        self.counts.colors > 1
            && self.turns.accepts(|row| {
                row.iter()
                    .any(|t| t.accepts(|turn| turn.stones.accepts(|ids| ids.len() > 1)))
            })
    }

    fn matches(&self, c: &Rules) -> bool {
        self.counts == c.counts
            && self.ko_rule.matches(&c.ko_rule)
            && self.komi.matches_vec(&c.komi, |m, &k| m.matches(k))
            && self.stones.matches_vec(&c.stones, Choice::matches)
            && self
                .scoring
                .matches_vec(&c.scoring, |m, w| m.accepts(|p| p.matches(w)))
            && self.forced_pass_only.matches(&c.forced_pass_only)
            && self.allow_suicide.matches(&c.allow_suicide)
            && self.max_plies.matches(c.max_plies)
            && self
                .global_limits
                .matches_vec(&c.global_limits, |m, &n| m.matches(n))
            && self
                .player_limits
                .matches_vec(&c.player_limits, |row, limits| {
                    row.matches_vec(limits, |m, &n| m.matches(n))
                })
            && self.turns.matches_vec(&c.turns, |m, t| {
                let mut turn = t.clone();
                turn.sort_sets();
                m.accepts(|p| p.matches(&turn))
            })
            && self.setup.accepts(|row| {
                if row.is_empty() {
                    c.setup.iter().all(|&s| s == 0)
                } else {
                    row.len() == c.setup.len()
                        && row.iter().zip(&c.setup).all(|(m, &n)| m.matches(n))
                }
            })
    }
}

impl ModelMatcher {
    pub fn read(value: Value) -> Result<Self> {
        let mut matcher: Self = serde_json::from_value(value).map_err(|e| e.to_string())?;
        BoardMatcher::normalize(&mut matcher.board.cleg, "cleg")?;
        matcher.validate()
    }

    fn validate(mut self) -> Result<Self> {
        if self.board.cleg.is_empty() {
            return Err("Declare at least one Cleg program.".into());
        }
        self.rules.validate("rules", RuleMatcher::validate)?;
        self.capacity()?;
        Ok(self)
    }

    pub(super) fn capacity(&self) -> Result<Counts> {
        let rules = self.rules.alternatives().unwrap_or_default();
        Counts::capacity(rules.iter().map(|r| r.counts))
    }

    pub(super) fn has_multiple_shapes(&self) -> bool {
        let rules = self.rules.alternatives().expect("validated Go matcher");
        rules
            .windows(2)
            .any(|pair| pair[0].counts != pair[1].counts)
    }

    /// A network needs to mark a pending site if any accepted turn can
    /// offer more than one color, even when the first training source cannot.
    pub(super) fn needs_selection(&self) -> bool {
        self.rules.accepts(RuleMatcher::needs_selection)
    }

    pub fn matches(&self, program: &str, rules: &Rules) -> bool {
        self.board.matches(program) && self.rules.accepts(|r| r.matches(rules))
    }
}
