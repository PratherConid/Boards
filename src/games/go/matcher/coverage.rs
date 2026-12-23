//! Check generators against the same per-field predicates used at play time.
//! Only fields matched as a single object (a turn, palette, owner set or
//! opening) need joint choices. Independent columns are checked directly.
use super::{indexed, Choice, ModelMatcher, Result, Turn};
use crate::{
    ai::generation::{GeneratedVec, Generator, Literal, Resolve},
    generated::Board,
    go::generator::{Ids, RuleGenerator, TurnGenerator},
    Id,
};
use itertools::Itertools;
use std::{collections::BTreeSet, ops::RangeInclusive};

fn check(field: &str, covered: bool) -> Result<()> {
    covered
        .then_some(())
        .ok_or_else(|| format!("Generated {field} is outside gameConfigMatcher."))
}

fn choices<T: Literal + PartialEq>(input: &Generator<T>, matcher: &Choice<T>) -> bool {
    input.alternatives().iter().all(|v| matcher.matches(v))
}

fn rows<T: Resolve, M>(
    input: &GeneratedVec<T>,
    matchers: &[M],
    test: impl Fn(&M, &T) -> bool,
) -> bool {
    input
        .alternatives()
        .iter()
        .all(|row| indexed(matchers, row, &test))
}

impl ModelMatcher {
    pub(in crate::go) fn covers(
        &self,
        board: &Board,
        rules: &Generator<RuleGenerator>,
        sizes: RangeInclusive<u64>,
    ) -> Result<()> {
        let covered = match board {
            Board::Cleg { identity, .. } => self.matches_board(Some(identity), None),
            Board::Graph(graph) => self.matches_board(None, Some(&graph.neighbors)),
        };
        check("board", covered)?;
        for r in rules.alternatives() {
            self.covers_rules(r, &sizes)?;
        }
        Ok(())
    }

    fn covers_rules(&self, r: &RuleGenerator, sizes: &RangeInclusive<u64>) -> Result<()> {
        for row in r.komi.alternatives() {
            check("komi", row.len() == self.komi.len())?;
            for (seat, (k, m)) in row.iter().zip(&self.komi).enumerate() {
                check(&format!("komi[{seat}]"), k.covered_by(m))?;
            }
        }
        check("koRule", choices(&r.ko_rule, &self.ko_rule))?;
        check("scoreRule", choices(&r.score_rule, &self.score_rule))?;
        check(
            "forcedPassOnly",
            choices(&r.forced_pass_only, &self.forced_pass_only),
        )?;
        check(
            "allowSuicide",
            choices(&r.allow_suicide, &self.allow_suicide),
        )?;
        for bounds in r.move_bounds.alternatives() {
            check("maxPlies", bounds.covered_by(&self.max_plies, sizes))?;
        }
        check(
            "playerLimits",
            rows(&r.player_limits, &self.player_limits, |limits, row| {
                rows(row, limits, |m, limit| limit.covered_by(m))
            }),
        )?;
        check(
            "globalLimits",
            rows(&r.global_limits, &self.global_limits, |m, limit| {
                limit.covered_by(m)
            }),
        )?;
        check(
            "turns",
            rows(&r.turns, &self.turns, |m, turn| {
                turn.alternatives().iter().all(|t| covers_turn(m, t))
            }),
        )?;
        check(
            "stoneOwners",
            rows(&r.stone_owners, &self.stone_owners, |m, row| match m {
                Choice::Any {} => true,
                Choice::OneOf { values } => sets(row, values.iter()).is_some(),
            }),
        )?;
        if let Choice::OneOf { values } = &self.stones {
            for row in r.stones.alternatives() {
                let mut palettes = row
                    .iter()
                    .map(|color| color.alternatives().iter().unique().cloned())
                    .multi_cartesian_product();
                check("stones", palettes.all(|v| values.contains(&v)))?;
            }
        }
        if let Choice::OneOf { values } = &self.setup {
            for row in r.setup.alternatives() {
                let mut openings = row
                    .iter()
                    .map(|id| id.values().unique())
                    .multi_cartesian_product();
                check(
                    "setup",
                    openings.all(|mut v| {
                        if v.iter().all(|&s| s == 0) {
                            v.clear();
                        }
                        values.contains(&v)
                    }),
                )?;
            }
        }
        Ok(())
    }
}

// Go normalizes these lists as sets. Fold mandatory IDs first, then walk
// the remaining choices depth first. Equal prefixes at the same depth have
// identical continuations. Stop at the first uncovered set, even for a row
// with far more combinations than the model can accept.
fn sets<'a>(
    input: &Ids,
    allowed: impl Iterator<Item = &'a Vec<u64>>,
) -> Option<BTreeSet<Vec<u64>>> {
    let allowed: BTreeSet<_> = allowed.collect();
    let mut results = BTreeSet::new();
    for row in input.alternatives() {
        let (fixed, variable): (Vec<_>, Vec<_>) = row.iter().partition(|id| {
            let (lo, hi) = id.bounds();
            lo == hi
        });
        let required = fixed
            .into_iter()
            .map(|id| id.bounds().0)
            .sorted()
            .dedup()
            .collect_vec();
        let mut stack = vec![(0, required)];
        let mut seen = BTreeSet::new();
        while let Some((i, set)) = stack.pop() {
            let Some(cell) = variable.get(i) else {
                if !allowed.contains(&set) {
                    return None;
                }
                results.insert(set);
                continue;
            };
            for value in cell.values().unique() {
                let mut next = set.clone();
                if let Err(at) = next.binary_search(&value) {
                    next.insert(at, value);
                }
                if !allowed
                    .iter()
                    .any(|v| next.iter().all(|id| v.binary_search(id).is_ok()))
                {
                    return None;
                }
                if seen.insert((i, next.clone())) {
                    stack.push((i + 1, next));
                }
            }
        }
    }
    Some(results)
}

fn covers_turn(m: &Choice<Turn>, t: &TurnGenerator) -> bool {
    let Choice::OneOf { values } = m else {
        return true;
    };
    let Some(stones) = sets(&t.stones, values.iter().map(|v| &v.stones)) else {
        return false;
    };
    let Some(protected) = sets(&t.protected, values.iter().map(|v| &v.protected)) else {
        return false;
    };
    let Some(friendly) = sets(&t.friendly, values.iter().map(|v| &v.friendly)) else {
        return false;
    };
    itertools::iproduct!(t.player.values().unique(), &stones, &protected, &friendly).all(
        |(player, s, p, f)| {
            values.iter().any(|v| {
                v.player == Id::new(player)
                    && &v.stones == s
                    && &v.protected == p
                    && &v.friendly == f
            })
        },
    )
}
