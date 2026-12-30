//! Draw one training row per sampled action from the retained split.
use super::{
    data::{
        window::{Mode, Window},
        Game, Partition,
    },
    runner::game_record::Pick,
    settings::{SampleBy, Training},
    Result,
};
use crate::game::Sampler;
use bigdecimal::{BigDecimal, ToPrimitive};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::{BTreeMap, HashSet};

#[derive(Serialize, Deserialize)]
pub struct State {
    rng: u64,
    /// Sum of min(fresh training rows, target window rows) across collections.
    rated_rows: usize,
}

impl State {
    pub fn new(seed: u64) -> Self {
        Self {
            rng: seed,
            rated_rows: 0,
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

/// Source weights only affect starts. The training split can contain
/// games from any number of sources and runs, including partial games.
enum Population<'a> {
    Game(Vec<&'a Game>),
    Decision(Vec<(usize, &'a Game)>),
}

impl<'a> Population<'a> {
    fn new(games: &'a [Game], by: SampleBy) -> Self {
        let train = games
            .iter()
            .filter(|g| g.partition == Some(Partition::Train));
        match by {
            SampleBy::Game => Self::Game(train.collect()),
            SampleBy::Decision => Self::Decision(
                train
                    .scan(0, |end, game| {
                        *end += game.retained.rows;
                        Some((*end, game))
                    })
                    .collect(),
            ),
        }
    }

    fn pick(&self, rng: &mut Sampler) -> Option<(usize, usize)> {
        let (game, offset) = match self {
            Self::Game(games) => {
                if games.is_empty() {
                    return None;
                }
                let game = games[rng.index(games.len())];
                (game, rng.index(game.retained.rows))
            }
            Self::Decision(ends) => {
                let slot = rng.index(ends.last()?.0);
                let i = ends.partition_point(|&(end, _)| end <= slot);
                let (end, game) = ends[i];
                (game, slot - (end - game.retained.rows))
            }
        };
        Some((game.id, game.retained.first_sample + offset))
    }
}

pub struct Draws<'a> {
    state: &'a mut State,
    window: &'a Window<'a>,
    population: Population<'a>,
    waiting: bool,
    pub limit: usize,
    fraction: f64,
    pub used: usize,
    batches: BTreeMap<usize, usize>,
    unique: HashSet<(usize, usize)>,
}

impl<'a> Draws<'a> {
    pub fn new(state: &'a mut State, window: &'a Window<'a>, training: &Training) -> Result<Self> {
        let rate = training.samples_per_fresh;
        let data = &window.dataset;
        let waiting = window.mode == Mode::Collecting;
        let previous = credit(state.rated_rows, rate)?.0;
        state.rated_rows = state
            .rated_rows
            .checked_add(data.fresh_training_rows.min(data.window_rows))
            .ok_or("Training row count overflow.")?;
        let (allowance, fraction) = credit(state.rated_rows, rate)?;
        let limit = if waiting { 0 } else { allowance - previous };
        Ok(Self {
            state,
            window,
            population: Population::new(window.games, training.sample_by),
            waiting,
            limit,
            fraction,
            used: 0,
            batches: BTreeMap::new(),
            unique: HashSet::new(),
        })
    }

    pub(super) fn next_sample(&mut self) -> Result<Option<Pick<'a>>> {
        if self.used == self.limit {
            return Ok(None);
        }
        let mut rng = Sampler(self.state.rng);
        let (id, index) = self
            .population
            .pick(&mut rng)
            .ok_or("Empty training window.")?;
        self.state.rng = rng.0;
        let sample = self
            .window
            .record(id)?
            .samples()
            .nth(index)
            .ok_or_else(|| format!("Missing sample {index} in game {id}."))?;
        self.unique.insert((id, sample.row.policy_index));
        self.used += 1;
        Ok(Some(sample))
    }

    pub(super) fn record_batch(&mut self, rows: usize) {
        *self.batches.entry(rows).or_default() += 1;
    }

    pub fn finish(self) -> Value {
        let unused = self.limit - self.used;
        let reason = if self.waiting {
            "min rows"
        } else if unused > 0 {
            "step limit"
        } else if self.limit == 0 && self.fraction == 0. {
            "no fresh training rows"
        } else {
            "row limit"
        };
        let batches = self
            .batches
            .into_iter()
            .map(|(rows, count)| json!({"rows":rows,"count":count}))
            .collect::<Vec<_>>();
        json!({"samples":self.used,"sampleLimit":self.limit,"unusedRows":unused,
            "carriedRows":self.fraction, "constraint":reason,"uniqueDecisions":self.unique.len(),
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
