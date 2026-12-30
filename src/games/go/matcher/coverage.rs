//! The training side of Go matching. Check whole rule, turn and scoring
//! alternatives together. No boards or random choices are drawn here.
mod sets;

use super::{
    fields::{ColorScoringMatcher, ScoringTables, TurnMatcher},
    ModelMatcher, Number, Result, RuleMatcher,
};
use crate::{
    ai::generation::{
        coverage::{categorical, choices, fields, number, vector, Cases, Coverage},
        Generator,
    },
    go::generator::{ColorScoringGenerator, RuleGenerator, ScoringGenerator, TurnGenerator},
};
use std::ops::RangeInclusive;

impl ModelMatcher {
    pub(in crate::go) fn check_programs<'a>(
        &self,
        programs: impl Iterator<Item = &'a str>,
    ) -> Result<()> {
        for program in programs {
            if !self.board.matches(program) {
                return Err(format!(
                    "Generated board is outside gameConfigMatcher: {program}"
                ));
            }
        }
        Ok(())
    }

    pub(in crate::go) fn covers_rules(
        &self,
        rules: &Generator<RuleGenerator>,
        sizes: RangeInclusive<u64>,
    ) -> Result<()> {
        // Nested vectors are indexed against their own shape. A wildcard
        // inside another shape must never contribute to this proof.
        let patterns = self.rules.alternatives().expect("validated Go matcher");
        for rule in rules.alternatives() {
            let matching: Vec<_> = patterns
                .iter()
                .filter(|m| m.counts == rule.counts)
                .collect();
            if matching.is_empty() {
                return Err(
                    "Generated seatCount, colorCount or turnCount differs from gameConfigMatcher."
                        .into(),
                );
            }
            cover_rules(rule, &matching, &sizes)
                .map_err(|field| format!("Generated {field} is outside gameConfigMatcher."))?;
        }
        Ok(())
    }
}

fn cover_rules(r: &RuleGenerator, ms: &[&RuleMatcher], sizes: &RangeInclusive<u64>) -> Coverage {
    let mut cases = openings(r, ms, sizes)?;
    cases.and("komi", vector(&r.komi, &fields(ms, |m| &m.komi), number))?;
    cases.and(
        "koRule",
        categorical(&r.ko_rule, &fields(ms, |m| &m.ko_rule)),
    )?;
    cases.and(
        "forcedPassOnly",
        categorical(&r.forced_pass_only, &fields(ms, |m| &m.forced_pass_only)),
    )?;
    cases.and(
        "allowSuicide",
        categorical(&r.allow_suicide, &fields(ms, |m| &m.allow_suicide)),
    )?;
    cases.and(
        "stones",
        vector(&r.stones, &fields(ms, |m| &m.stones), categorical),
    )?;
    cases.and("scoring", scoring(r, &fields(ms, |m| &m.scoring)))?;
    cases.and(
        "playerLimits",
        vector(
            &r.player_limits,
            &fields(ms, |m| &m.player_limits),
            |row, ms| vector(row, ms, number),
        ),
    )?;
    cases.and(
        "globalLimits",
        vector(&r.global_limits, &fields(ms, |m| &m.global_limits), number),
    )?;
    cases.and(
        "turns",
        vector(&r.turns, &fields(ms, |m| &m.turns), |g, ms| {
            choices(g.alternatives(), ms, turn)
        }),
    )?;
    Ok(cases)
}

// A blank opening expands to one zero per vertex. Its length and a
// size-dependent ply limit must be checked on the same board.
fn openings(r: &RuleGenerator, ms: &[&RuleMatcher], sizes: &RangeInclusive<u64>) -> Coverage {
    let setups = fields(ms, |m| &m.setup);
    let limits = fields(ms, |m| &m.max_plies);
    let mut result = Cases::default();
    for row in r.setup.alternatives() {
        for span in sets::opening_sizes(row.len(), &setups, sizes)? {
            let mut cases = Cases::all(ms.len());
            cases.and("setup", sets::setup(row, &setups, *span.start()))?;
            let mut plies = Cases::default();
            for bounds in r.move_bounds.alternatives() {
                plies.extend(bounds.coverage(&limits, &span).map_err(|_| "maxPlies")?);
            }
            cases.and("maxPlies", Ok(plies))?;
            result.extend(cases);
        }
    }
    Ok(result)
}

fn scoring(r: &RuleGenerator, ms: &[&ScoringTables]) -> Coverage {
    let mut cases = Cases::default();
    for branch in r.scoring.alternatives() {
        match branch {
            ScoringGenerator::Preset { method, owners } => {
                // One method for the entire board, even when ownership of
                // each color is drawn independently.
                for &method in method.alternatives() {
                    cases.extend(vector(owners, ms, |row, patterns| {
                        let mut rows = Cases::default();
                        for flags in row.alternatives() {
                            for weights in
                                method.possible_colors(flags.iter().map(Generator::alternatives))
                            {
                                rows.observe(patterns, |m| m.accepts(|p| p.matches(&weights)))?;
                            }
                        }
                        Ok(rows)
                    })?);
                }
            }
            ScoringGenerator::Custom { colors } => {
                cases.extend(vector(colors, ms, |g, ms| {
                    choices(g.alternatives(), ms, coefficients)
                })?);
            }
        }
    }
    Ok(cases)
}

fn coefficients(g: &ColorScoringGenerator, ms: &[&ColorScoringMatcher]) -> Coverage {
    let mut cases = Cases::all(ms.len());
    cases.and(
        "territory",
        vector(&g.territory, &fields(ms, |m| &m.territory), number),
    )?;
    cases.and(
        "stones",
        vector(&g.stones, &fields(ms, |m| &m.stones), number),
    )?;
    cases.and(
        "captures",
        vector(&g.captures, &fields(ms, |m| &m.captures), |row, ms| {
            vector(row, ms, number)
        }),
    )?;
    Ok(cases)
}

fn turn(g: &TurnGenerator, ms: &[&TurnMatcher]) -> Coverage {
    let mut cases = Cases::all(ms.len());
    cases.and("player", number(&g.player, &fields(ms, |m| &m.player)))?;
    cases.and(
        "stones",
        sets::colors(&g.stones, &fields(ms, |m| &m.stones)),
    )?;
    cases.and(
        "protected",
        sets::colors(&g.protected, &fields(ms, |m| &m.protected)),
    )?;
    cases.and(
        "friendly",
        sets::colors(&g.friendly, &fields(ms, |m| &m.friendly)),
    )?;
    Ok(cases)
}
