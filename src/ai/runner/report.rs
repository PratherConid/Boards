//! Report work performed during this collection. Completed records keep their
//! entire histories, including work done by earlier models.
use super::{record::Record, Options};
use crate::Result;
use serde_json::{json, Value};

pub(super) struct Start {
    plies: usize,
    visits: Vec<u64>,
}

impl Start {
    pub fn at(record: &Record) -> Self {
        Self {
            plies: record.plies,
            visits: record.visits.clone(),
        }
    }
}

#[derive(Default)]
pub(super) struct Totals {
    pub games: usize,
    samples: usize,
    plies: usize,
    visits: Vec<u64>,
    searches: Vec<u64>,
    wins: [usize; 2],
    latency: Vec<Vec<u64>>,
}

impl Totals {
    pub fn new(players: usize) -> Self {
        Self {
            visits: vec![0; players],
            searches: vec![0; players],
            latency: vec![vec![]; players],
            ..Self::default()
        }
    }

    pub fn add(&mut self, record: &mut Record, start: Start) -> Result<()> {
        self.plies += record.plies - start.plies;
        for (k, latency) in record.latency_us.iter_mut().enumerate() {
            self.visits[k] += record.visits[k] - start.visits[k];
            self.searches[k] += latency.len() as u64;
            self.latency[k].append(latency);
        }
        if record.result.is_some() {
            // All sample counts become final together, even for a game that
            // was parked across several collections.
            self.samples += record.samples();
            self.games += 1;
            if record.plan.paired() {
                if let Some(winner) = record.winning_player()? {
                    self.wins[winner] += 1;
                }
            }
        }
        Ok(())
    }

    pub fn report(self, o: &Options, metrics: Vec<Value>, seconds: f64, playing: f64) -> Value {
        let latency: Vec<_> = self
            .latency
            .into_iter()
            .map(|mut samples| {
                samples.sort_unstable();
                let quantile = |p| samples.get(samples.len() * p / 100).copied();
                json!({"p50":quantile(50usize), "p95":quantile(95usize)})
            })
            .collect();

        // All terminal games, including automatic endings. The comparison layer
        // decides which reversed pairs supply evidence for model selection.
        let outcomes = o.plan.paired().then(|| json!({
        "wins":self.wins[0], "losses":self.wins[1], "draws":self.games - self.wins.iter().sum::<usize>(),
    }));
        json!({
            "games":self.games,"plies":self.plies,"samples":self.samples,"seconds":seconds,
            "visits":self.visits,"searches":self.searches,"workers":o.runtime.workers,
            "visitsPerSecond":self.visits.iter().sum::<u64>() as f64 / seconds,
            "inference":metrics,"playingSeconds":playing, "gamesPerWorker":o.runtime.slots,"rawOutcomes":outcomes,"latencyUs":latency,
        })
    }
}
