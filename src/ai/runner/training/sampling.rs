//! Family selection is independent of generation quotas. A row allowance
//! can interrupt a batch, but never a decision with several trained prefixes.
use super::{
    data::{
        window::{Mode, Window},
        Locator,
    },
    Result,
};
use crate::game::Sampler;
use bigdecimal::{BigDecimal, ToPrimitive};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::{BTreeMap, HashSet};

#[derive(Serialize, Deserialize)]
pub struct Draw {
    #[serde(flatten)]
    pub loc: Locator,
    pub index: usize,
}

#[derive(Serialize, Deserialize)]
pub struct State {
    rng: u64,
    /// Rows which earn samplesPerFresh. The first self-play fit has its
    /// own allowance and does not contribute to the fractional balance.
    rated_rows: usize,
    blocked: usize,
    pub(super) pending: Option<Draw>,
    pub exposure: BTreeMap<String, usize>,
}

impl State {
    pub fn new(seed: u64) -> Self {
        Self {
            rng: seed,
            rated_rows: 0,
            blocked: 0,
            pending: None,
            exposure: BTreeMap::new(),
        }
    }
}

/// Compute cumulative decimal credit before taking its integer part. For
/// example 100 rows at 0.29 earn exactly 29, independent of iteration cuts.
fn credit(fresh: usize, rate: f64) -> Result<(usize, f64)> {
    let amount = rate.to_string().parse::<BigDecimal>()? * fresh as u64;
    let rows = amount
        .to_usize()
        .ok_or("Training row allowance overflow.")?;
    let fraction = (amount - rows as u64)
        .to_f64()
        .ok_or("Invalid fractional credit.")?;
    Ok((rows, fraction))
}

impl Window<'_> {
    fn pick(&self, rng: &mut Sampler) -> Option<Draw> {
        let last = self.families.last()?;
        let pick = rng.fraction() * last.end;
        let i = self.families.partition_point(|f| f.end <= pick);
        let family = self.families.get(i).unwrap_or(last);
        let ends = &family.decision_ends;
        let (game, index) = if let Some(&n) = ends.last() {
            let offset = rng.index(n);
            let i = ends.partition_point(|end| *end <= offset);
            let base = if i == 0 { 0 } else { ends[i - 1] };
            (&self.games[family.games[i]], offset - base)
        } else {
            let g = &self.games[family.games[rng.index(family.games.len())]];
            (g, rng.index(g.retained.decisions))
        };
        Some(Draw {
            loc: game.loc.clone(),
            index: game.retained.first_decision + index,
        })
    }
}

pub struct Draws<'a> {
    state: &'a mut State,
    waiting: bool,
    pub limit: usize,
    fraction: f64,
    deferred: usize,
    pub used: usize,
    decisions: BTreeMap<String, usize>,
    batches: BTreeMap<(usize, usize), usize>,
    unique: HashSet<(usize, usize)>,
}

impl<'a> Draws<'a> {
    pub fn new(state: &'a mut State, window: &Window, steps: usize, rate: f64) -> Result<Self> {
        let (limit, fraction) = match window.mode {
            Mode::Collecting => (0, credit(state.rated_rows, rate)?.1),
            Mode::SelfPlay if steps == 0 => (window.total_rows, 0.),
            Mode::SelfPlay | Mode::Offline => {
                let previous = credit(state.rated_rows, rate)?.0;
                state.rated_rows = state
                    .rated_rows
                    .checked_add(window.fresh_rows)
                    .ok_or("Training row count overflow.")?;
                let (allowance, fraction) = credit(state.rated_rows, rate)?;
                let limit = (allowance - previous)
                    .checked_add(state.blocked)
                    .ok_or("Deferred credit overflow.")?;
                (limit, fraction)
            }
        };
        Ok(Self {
            state,
            waiting: window.mode == Mode::Collecting,
            limit,
            fraction,
            deferred: 0,
            used: 0,
            decisions: BTreeMap::new(),
            batches: BTreeMap::new(),
            unique: HashSet::new(),
        })
    }

    pub fn next(&mut self, window: &Window) -> Option<Draw> {
        if self.used == self.limit || self.deferred > 0 {
            return None;
        }
        if let Some(draw) = self.state.pending.take() {
            return Some(draw);
        }
        let mut rng = Sampler(self.state.rng);
        let draw = window.pick(&mut rng)?;
        self.state.rng = rng.0;
        Some(draw)
    }

    pub fn accept(&mut self, draw: Draw, rows: usize) -> bool {
        if rows > self.limit - self.used {
            self.state.pending = Some(draw);
            self.deferred = rows;
            return false;
        }
        *self
            .state
            .exposure
            .entry(draw.loc.family.clone())
            .or_default() += 1;
        self.unique.insert((draw.loc.id, draw.index));
        *self.decisions.entry(draw.loc.family).or_default() += 1;
        self.used += rows;
        true
    }

    pub fn batch(&mut self, decisions: usize, rows: usize) {
        *self.batches.entry((decisions, rows)).or_default() += 1;
    }

    pub fn finish(self) -> Value {
        // Step limits cannot bank a backlog. Only fractional credit and
        // credit blocked by an unaffordable move are carried to the next fit.
        let unused = self.limit - self.used;
        if !self.waiting {
            self.state.blocked = if self.deferred > 0 { unused } else { 0 };
        }
        let reason = if self.waiting {
            "min rows"
        } else if self.deferred > 0 {
            "deferred decision"
        } else if unused > 0 {
            "step limit"
        } else if self.limit == 0 && self.fraction == 0. {
            "no fresh training rows"
        } else {
            "row limit"
        };
        let batches=self.batches.into_iter().map(|((decisions,rows),count)|
            json!({"decisions":decisions,"rows":rows,"count":count})).collect::<Vec<_>>();
        json!({"samples":self.used,"sampleLimit":self.limit,"unusedRows":unused,
            "carriedRows":self.state.blocked as f64+self.fraction,"deferredRows":self.deferred,
            "constraint":reason,"decisions":self.decisions,"uniqueDecisions":self.unique.len(),
            "batches":batches})
    }
}

#[test]
fn decimal_credit_counts_whole_rows_at_the_boundary() -> Result<()> {
    assert_eq!(credit(99, 0.29)?, (28, 0.71));
    assert_eq!(credit(100, 0.29)?, (29, 0.));
    assert_eq!(credit(101, 0.29)?, (29, 0.29));
    assert_eq!(credit(1, 1e-40)?, (0, 1e-40));
    assert!(credit(usize::MAX, 2.).is_err());
    Ok(())
}
