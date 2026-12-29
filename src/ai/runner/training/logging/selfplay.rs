use super::{eta, number, Log};
use crate::ai::runner::{plan::SearchPlan, record::Record, training::data::Game};
use serde_json::{json, Value};
use std::{
    fmt::Write,
    time::{Duration, Instant},
};

pub struct SelfPlay<'a> {
    log: Log,
    model: &'a str,
    total: usize,
    recovered: usize,
    start: Instant,
}

impl Log {
    pub fn self_play<'a>(
        self,
        total: usize,
        recovered: usize,
        model: &'a str,
        plan: &SearchPlan,
    ) -> SelfPlay<'a> {
        if let SearchPlan::SelfPlay(p) = plan {
            self.line(format_args!(
                "Self-play   target={total} games   teacher={model}   visits full={} cheap={} ({:.1}% cheap)",
                p.visits, p.cheap_visits, 100. * p.cheap_probability
            ));
            if !p.utility.is_empty() {
                self.line(format_args!("Search utility   {}", json!(p.utility)));
            }
            self.line(format_args!("Self-play sampling   {}", json!(p.sampling)));
        }
        if recovered > 0 {
            self.line(format_args!(
                "Recovered {recovered} games   target={total}   remaining={}",
                total.saturating_sub(recovered)
            ));
        }
        SelfPlay {
            log: self,
            model,
            total,
            recovered,
            start: Instant::now(),
        }
    }

    pub fn heartbeat(self, report: &dyn Fn(usize)) -> Option<(Duration, &dyn Fn(usize))> {
        self.enabled().then_some((self.interval, report))
    }

    pub fn inference(self, stats: &Value) {
        if self.level < 2 {
            return;
        }
        for service in stats["inference"].as_array().into_iter().flatten() {
            let seconds = service["forwardUs"].as_f64().unwrap_or_default() * 1e-6;
            self.line(format_args!(
                "Inference   model={}   runtime={}   rows={}   batches={}   mean batch={}   \
                 total forward={seconds:.3}s",
                service["model"],
                service["runtime"],
                service["evaluated"],
                service["batches"],
                number(&service["meanBatch"], 2)
            ));
            for (index, worker) in service["workers"]
                .as_array()
                .into_iter()
                .flatten()
                .enumerate()
            {
                let forward = worker["forwardUs"].as_f64().unwrap_or_default() * 1e-6;
                self.line(format_args!(
                    "  Worker {index}   device={}   rows={}   batches={}   forward={forward:.3}s",
                    worker["device"], worker["evaluated"], worker["batches"]
                ));
            }
        }
    }
}

impl SelfPlay<'_> {
    pub fn idle(&self, fresh: usize) {
        let elapsed = self.start.elapsed().as_secs_f64();
        self.log.line(format_args!(
            "Self-play in progress   games={}   target={}   elapsed={elapsed:.1}s{}",
            self.recovered + fresh,
            self.total,
            self.eta(elapsed, fresh)
        ));
    }

    fn eta(&self, elapsed: f64, fresh: usize) -> String {
        // Resumed games took time in another process. Exclude them from the rate.
        if self.recovered + fresh >= self.total {
            return String::new();
        }
        eta(elapsed, fresh as f64 / (self.total - self.recovered) as f64)
    }

    /// Read transient results before the record is consumed by verification.
    pub fn result(&self, record: &Record) -> String {
        let mut details = String::new();
        if self.log.enabled() {
            let _ = write!(details, "plies={}", record.plies);
            for (key, counts) in &record.counts {
                let _ = write!(details, "   {key}={}", json!(counts));
            }
            if let Some(result) = &record.result {
                let _ = write!(
                    details,
                    "   winners={}   end={}",
                    json!(result.winners),
                    json!(result.kind)
                );
            }
        }
        details
    }

    pub fn game(&self, fresh: usize, game: &Game, details: &str) {
        if !self.log.enabled() {
            return;
        }
        let elapsed = self.start.elapsed().as_secs_f64();
        let seed = game
            .board_seed
            .map(|s| format!("   boardSeed={s}"))
            .unwrap_or_default();
        self.log.line(format_args!(
            "Game {}   target={}   task={}   model={}   source={}   vertices={}{}   {details}   rows={}   elapsed={elapsed:.1}s{}",
            self.recovered + fresh, self.total, game.key.2, self.model, game.source,
            game.size, seed, game.retained.rows, self.eta(elapsed, fresh)
        ));
    }

    pub fn finish(&self, games: usize, stats: &Value) {
        let seconds = self.start.elapsed().as_secs_f64();
        self.log.line(format_args!(
            "Self-play complete   new games={games}   carried in={}   in progress={}   elapsed={seconds:.2}s   games/s={:.3}   visits/s={}",
            stats["carriedIn"], stats["inProgress"], games as f64 / seconds, number(&stats["visitsPerSecond"], 1)
        ));
        self.log.inference(stats);
    }
}
