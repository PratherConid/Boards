//! Predicates for the nested records in Go rules.
use super::{Choice, ChoiceVec, Counts, Number, Result};
use crate::go::{config::Turn, scoring::Scoring};
use serde::{Deserialize, Serialize};

type Points = ChoiceVec<Number<f64>>;
pub(super) type ScoringTables = ChoiceVec<Choice<ColorScoringMatcher>>;

#[derive(Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct ColorScoringMatcher {
    pub territory: Points,
    pub stones: Points,
    pub captures: ChoiceVec<Points>,
}

impl ColorScoringMatcher {
    pub fn validate(&mut self, seats: usize) -> Result<()> {
        let points = |row: &mut Points| {
            row.validate_vec("scoring row", seats, |x| {
                x.validate("score", f64::is_finite)
            })
        };
        points(&mut self.territory)?;
        points(&mut self.stones)?;
        self.captures
            .validate_vec("scoring.captures", seats, points)
    }

    pub fn matches(&self, value: &Scoring) -> bool {
        let points = |m: &Points, v: &Vec<f64>| m.matches_vec(v, |n, &x| n.matches(x));
        points(&self.territory, &value.territory)
            && points(&self.stones, &value.stones)
            && self.captures.matches_vec(&value.captures, points)
    }
}

pub(super) type Ids = ChoiceVec<Number<u64>>;

fn empty() -> Ids {
    Choice::Single(vec![])
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct TurnMatcher {
    pub player: Number<u64>,
    pub stones: Ids,
    #[serde(default = "empty")]
    pub protected: Ids,
    #[serde(default = "empty")]
    pub friendly: Ids,
}

impl TurnMatcher {
    pub fn validate(&mut self, counts: Counts) -> Result<()> {
        self.player
            .validate("turn player", |id| id < counts.seats as u64)?;
        for (name, set) in [
            ("offered stones", &mut self.stones),
            ("protected stones", &mut self.protected),
            ("friendly stones", &mut self.friendly),
        ] {
            set.validate(name, |row| {
                for id in row.iter() {
                    id.validate(name, |n| n > 0 && n <= counts.colors as u64)?;
                }
                // A literal list denotes a set. Predicates address the
                // distinct members in ascending order.
                let key = |id: &Number<u64>| match id {
                    Number::Exact(n) => Some(*n),
                    _ => None,
                };
                if row.iter().all(|id| key(id).is_some()) {
                    row.sort_unstable_by_key(key);
                    row.dedup_by_key(|id| key(id));
                }
                if row.len() > counts.colors {
                    return Err(format!("Too many distinct {name}."));
                }
                Ok(())
            })?;
        }
        Ok(())
    }

    pub fn matches(&self, turn: &Turn) -> bool {
        let ids = |m: &Ids, v: &[u64]| m.matches_vec(v, |n, &x| n.matches(x));
        self.player.matches(turn.player.value())
            && ids(&self.stones, &turn.stones)
            && ids(&self.protected, &turn.protected)
            && ids(&self.friendly, &turn.friendly)
    }
}
