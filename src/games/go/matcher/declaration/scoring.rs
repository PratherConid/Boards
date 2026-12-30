//! Compile presets to the same coefficient predicates as custom scoring.
//! A method and an ownership table are joint choices for the whole game.
//! Independent ownership rows stay factored by color in the model.
use crate::{
    ai::matching::{Choice, ChoiceVec, Number},
    go::{
        config::Counts,
        matcher::fields::{ColorScoringMatcher, ScoringTables},
        scoring::{Scoring, ScoringMethod, ScoringSpec},
    },
    Result,
};
use std::borrow::Cow;
use strum::VariantArray;

type Ownership = ChoiceVec<ChoiceVec<Choice<bool>>>;
type Branch = ScoringSpec<Choice<ScoringMethod>, Ownership, ScoringTables>;
pub(super) type Declaration = Choice<Branch>;

fn alternatives<T>(mut values: Vec<T>) -> Choice<T> {
    if values.len() == 1 {
        Choice::Single(values.pop().unwrap())
    } else {
        Choice::OneOf { values }
    }
}

impl From<Scoring> for ColorScoringMatcher {
    fn from(value: Scoring) -> Self {
        let points = |v: Vec<f64>| Choice::Single(v.into_iter().map(Number::Exact).collect());
        Self {
            territory: points(value.territory),
            stones: points(value.stones),
            captures: Choice::Single(value.captures.into_iter().map(points).collect()),
        }
    }
}

/// An unrestricted vector has a known length in this rule shape. Expand
/// the wildcard into one row of independent wildcard cells.
fn rows<T: Clone>(input: &ChoiceVec<Choice<T>>, len: usize) -> Cow<'_, [Vec<Choice<T>>]> {
    match input.alternatives() {
        Some(rows) => Cow::Borrowed(rows),
        None => Cow::Owned(vec![vec![Choice::Any {}; len]]),
    }
}

fn table(
    method: ScoringMethod,
    matrix: &[ChoiceVec<Choice<bool>>],
    seats: usize,
) -> Result<Vec<Choice<ColorScoringMatcher>>> {
    let mut result = Vec::with_capacity(matrix.len());
    let mut expanded = 0usize;
    for row in matrix {
        let mut values = Vec::new();
        for flags in rows(row, seats).iter() {
            // A free flag doubles the number of capture matrices for this
            // color. Apply the scoring size check before materializing them.
            let free = flags
                .iter()
                .filter(|f| f.matches(&true) && f.matches(&false))
                .count();
            expanded = 1usize
                .checked_shl(free as u32)
                .and_then(|n| expanded.checked_add(n))
                .ok_or("scoring.owners has too many combinations.")?;
            Scoring::validate_dimensions(seats, expanded)
                .map_err(|e| format!("Expanding scoring.owners: {e}"))?;
            let choices = flags
                .iter()
                .map(|f| f.alternatives().unwrap_or(&[false, true]));
            values.extend(
                method
                    .possible_colors(choices)
                    .map(ColorScoringMatcher::from),
            );
        }
        result.push(alternatives(values));
    }
    Ok(result)
}

pub(super) fn compile(mut input: Declaration, counts: Counts) -> Result<ScoringTables> {
    let Counts { colors, seats, .. } = counts;
    let mut tables = vec![];
    let mut unrestricted = matches!(input, Choice::Any {});
    input.validate("scoring", |branch| {
        match branch {
            Branch::Custom { colors: choices } => {
                choices.validate_vec("scoring.colors", colors, |c| {
                    c.validate("scoring color", |p| p.validate(seats))
                })?;
                match choices.alternatives() {
                    Some(rows) => tables.extend_from_slice(rows),
                    None => unrestricted = true,
                }
            }
            Branch::Preset { method, owners } => {
                method.validate("scoring.method", |_| Ok(()))?;
                owners.validate_vec("scoring.owners", colors, |row| {
                    row.validate_vec("scoring.owners row", seats, |flag| {
                        flag.validate("ownership flag", |_| Ok(()))
                    })
                })?;
                for matrix in rows(owners, colors).iter() {
                    for &method in method.alternatives().unwrap_or(ScoringMethod::VARIANTS) {
                        tables.push(table(method, matrix, seats)?);
                    }
                }
            }
        }
        Ok(())
    })?;
    Ok(if unrestricted {
        Choice::Any {}
    } else {
        alternatives(tables)
    })
}
