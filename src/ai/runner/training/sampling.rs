//! Sample the entire retained training split. A row allowance can interrupt
//! a batch, but never a decision with several trained prefixes.
use super::{
    data::{
        window::{Mode, Window},
        Game, Partition,
    },
    runner::game_record::Sample,
    settings::{SampleBy, Training},
    Result,
};
use crate::game::Sampler;
use bigdecimal::{BigDecimal, ToPrimitive};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::{BTreeMap, HashSet};

#[derive(Serialize, Deserialize)]
struct Draw {
    id: usize,
    index: usize,
}

#[derive(Serialize, Deserialize)]
pub struct State {
    rng: u64,
    /// Sum of min(fresh training rows, target window rows) across collections.
    rated_rows: usize,
    blocked: usize,
    pending: Option<Draw>,
    pub decisions: usize,
}

impl State {
    pub fn pending_game(&self) -> Option<usize> {
        self.pending.as_ref().map(|draw| draw.id)
    }

    pub fn new(seed: u64) -> Self {
        Self {
            rng: seed,
            rated_rows: 0,
            blocked: 0,
            pending: None,
            decisions: 0,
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

/// Source quotas only schedule new games. The training split can contain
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
                        *end += game.retained.decisions;
                        Some((*end, game))
                    })
                    .collect(),
            ),
        }
    }

    fn pick(&self, rng: &mut Sampler) -> Option<Draw> {
        let (game, offset) = match self {
            Self::Game(games) => {
                if games.is_empty() {
                    return None;
                }
                let game = games[rng.index(games.len())];
                (game, rng.index(game.retained.decisions))
            }
            Self::Decision(ends) => {
                let slot = rng.index(ends.last()?.0);
                let i = ends.partition_point(|&(end, _)| end <= slot);
                let (end, game) = ends[i];
                (game, slot - (end - game.retained.decisions))
            }
        };
        Some(Draw {
            id: game.id,
            index: game.retained.first_sample + offset,
        })
    }
}

pub struct Draws<'a> {
    state: &'a mut State,
    window: &'a Window<'a>,
    population: Population<'a>,
    waiting: bool,
    pub limit: usize,
    fraction: f64,
    deferred: usize,
    pub used: usize,
    decisions: usize,
    batches: BTreeMap<(usize, usize), usize>,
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
        let limit = if waiting {
            0
        } else {
            (allowance - previous)
                .checked_add(state.blocked)
                .ok_or("Deferred credit overflow.")?
        };
        Ok(Self {
            state,
            window,
            population: Population::new(window.games, training.sample_by),
            waiting,
            limit,
            fraction,
            deferred: 0,
            used: 0,
            decisions: 0,
            batches: BTreeMap::new(),
            unique: HashSet::new(),
        })
    }

    fn next_draw(&mut self) -> Option<Draw> {
        if self.used == self.limit || self.deferred > 0 {
            return None;
        }
        if let Some(draw) = self.state.pending.take() {
            return Some(draw);
        }
        let mut rng = Sampler(self.state.rng);
        let draw = self.population.pick(&mut rng)?;
        self.state.rng = rng.0;
        Some(draw)
    }

    /// Defer a whole sample if its prefixes exceed the remaining row allowance.
    pub(super) fn next_sample(&mut self) -> Result<Option<Sample<'a>>> {
        let Some(draw) = self.next_draw() else {
            return Ok(None);
        };
        let sample = self
            .window
            .record(draw.id)?
            .sample(draw.index)
            .ok_or_else(|| format!("Missing sample {} in game {}.", draw.index, draw.id))?;
        let rows = sample.decision.rows.len();
        if rows > self.limit - self.used {
            self.state.pending = Some(draw);
            self.deferred = rows;
            return Ok(None);
        }
        self.state.decisions += 1;
        self.unique.insert((draw.id, sample.decision.event));
        self.decisions += 1;
        self.used += rows;
        Ok(Some(sample))
    }

    pub(super) fn record_batch(&mut self, decisions: usize, rows: usize) {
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
