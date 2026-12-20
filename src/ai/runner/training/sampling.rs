//! Family selection is independent of generation quotas. A row allowance
//! can interrupt a batch, but never a decision with several trained prefixes.
use super::{
    data::{window::Window, Game, Locator, Partition},
    settings::SampleBy,
    Result,
};
use crate::game::Sampler;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::collections::{BTreeMap, HashSet};

#[derive(Serialize, Deserialize)]
pub struct Draw {
    #[serde(flatten)]
    pub loc: Locator,
    pub index: usize,
}

#[derive(Serialize, Deserialize)]
pub struct Exposure {
    family: String,
    recipe: String,
    keys: Vec<String>,
    decisions: usize,
}

#[derive(Serialize, Deserialize)]
pub struct State {
    rng: u64,
    fresh: usize,
    blocked: usize,
    pending: Option<Draw>,
    pub exposure: Vec<Exposure>,
}

impl State {
    pub fn new(seed: u64) -> Self {
        Self {
            rng: seed,
            fresh: 0,
            blocked: 0,
            pending: None,
            exposure: vec![],
        }
    }

    fn observe(&mut self, loc: &Locator) {
        let index = self.exposure.binary_search_by(|x| {
            (&x.family, &x.recipe, &x.keys).cmp(&(&loc.family, &loc.recipe, &loc.keys))
        });
        match index {
            Ok(i) => self.exposure[i].decisions += 1,
            Err(i) => self.exposure.insert(
                i,
                Exposure {
                    family: loc.family.clone(),
                    recipe: loc.recipe.clone(),
                    keys: loc.keys.clone(),
                    decisions: 1,
                },
            ),
        }
    }
}

/// Compute cumulative decimal credit before taking its integer part. For
/// example 100 rows at 0.29 earn exactly 29, independent of iteration cuts.
fn credit(fresh: usize, rate: f64) -> Result<(usize, f64)> {
    let text = rate.to_string();
    let (whole, fraction) = text.split_once('.').unwrap_or((&text, ""));
    let digits = format!("{whole}{fraction}").parse::<u128>()?;
    let amount = digits
        .checked_mul(fresh as u128)
        .ok_or("Training row allowance overflow.")?;
    let Some(unit) = 10u128.checked_pow(fraction.len() as u32) else {
        // A finite f64 contributes at most 17 significant decimal digits.
        // Even usize::MAX such rows cannot earn one whole unit at this scale.
        return Ok((0, fresh as f64 * rate));
    };
    Ok((
        (amount / unit).try_into()?,
        (amount % unit) as f64 / unit as f64,
    ))
}

struct Family<'a> {
    end: f64,
    games: Vec<&'a Game>,
    ends: Vec<usize>,
}

impl Family<'_> {
    fn draw(&self, rng: &mut Sampler) -> Draw {
        if let Some(&n) = self.ends.last() {
            let offset = rng.index(n);
            let i = self.ends.partition_point(|end| *end <= offset);
            let base = if i == 0 { 0 } else { self.ends[i - 1] };
            Draw {
                loc: self.games[i].loc.clone(),
                index: offset - base,
            }
        } else {
            let game = self.games[rng.index(self.games.len())];
            Draw {
                loc: game.loc.clone(),
                index: rng.index(game.decisions),
            }
        }
    }
}

pub struct Draws<'a> {
    state: &'a mut State,
    families: Vec<Family<'a>>,
    limit: usize,
    fraction: f64,
    deferred: usize,
    pub used: usize,
    decisions: BTreeMap<String, usize>,
    batches: BTreeMap<(usize, usize), usize>,
    unique: HashSet<(String, usize)>,
    trace: Sha256,
}

impl<'a> Draws<'a> {
    pub fn new(
        state: &'a mut State,
        window: &'a Window,
        rate: f64,
        mode: SampleBy,
    ) -> Result<Self> {
        let previous = credit(state.fresh, rate)?.0;
        state.fresh = state
            .fresh
            .checked_add(window.fresh_rows)
            .ok_or("Training row count overflow.")?;
        let (allowance, fraction) = credit(state.fresh, rate)?;
        let limit = (allowance - previous)
            .checked_add(state.blocked)
            .ok_or("Deferred credit overflow.")?;
        let mut by_family = BTreeMap::<&str, Vec<&Game>>::new();
        for game in window
            .games
            .iter()
            .filter(|g| g.partition == Some(Partition::Train))
        {
            by_family.entry(&game.loc.family).or_default().push(game);
        }
        let mut sum = 0.;
        let families = by_family
            .into_iter()
            .map(|(name, games)| {
                sum += window.probabilities[name];
                let ends = if mode == SampleBy::Decision {
                    games
                        .iter()
                        .scan(0, |n, g| {
                            *n += g.decisions;
                            Some(*n)
                        })
                        .collect()
                } else {
                    vec![]
                };
                Family {
                    end: sum,
                    games,
                    ends,
                }
            })
            .collect();
        Ok(Self {
            state,
            families,
            limit,
            fraction,
            deferred: 0,
            used: 0,
            decisions: BTreeMap::new(),
            batches: BTreeMap::new(),
            unique: HashSet::new(),
            trace: Sha256::new(),
        })
    }

    pub fn next(&mut self) -> Option<Draw> {
        if self.used == self.limit || self.deferred > 0 {
            return None;
        }
        if let Some(draw) = self.state.pending.take() {
            return Some(draw);
        }
        let mut rng = Sampler(self.state.rng);
        let last = self.families.last()?;
        let pick = rng.fraction() * last.end;
        let i = self.families.partition_point(|f| f.end <= pick);
        let draw = self.families.get(i).unwrap_or(last).draw(&mut rng);
        self.state.rng = rng.0;
        Some(draw)
    }

    pub fn accept(&mut self, draw: Draw, rows: usize) -> bool {
        if rows > self.limit - self.used {
            self.state.pending = Some(draw);
            self.deferred = rows;
            return false;
        }
        self.state.observe(&draw.loc);
        let key = (draw.loc.raw, draw.index);
        self.trace.update(serde_json::to_vec(&key).unwrap());
        self.unique.insert(key);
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
        self.state.blocked = if self.deferred > 0 { unused } else { 0 };
        let reason = if self.deferred > 0 {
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
            "trace":format!("{:x}",self.trace.finalize()),"batches":batches})
    }
}

#[test]
fn decimal_credit_counts_whole_rows_at_the_boundary() -> Result<()> {
    assert_eq!(credit(99, 0.29)?, (28, 0.71));
    assert_eq!(credit(100, 0.29)?, (29, 0.));
    assert_eq!(credit(101, 0.29)?, (29, 0.29));
    Ok(())
}
