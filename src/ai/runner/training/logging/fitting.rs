use super::{eta, number, Log};
use crate::ai::runner::{
    learner::Diagnostics,
    training::{sampling::Draws, settings::Training},
};
use serde_json::Value;
use std::{fmt::Write, time::Instant};

/// The step and row budgets are independent. Either can end the fit.
pub struct FitLog<'a> {
    log: Log,
    cfg: &'a Training,
    start: Instant,
    last: Instant,
    previous_samples: usize,
    lr: f64,
}

impl Log {
    pub fn fitting(
        self,
        cfg: &Training,
        lr: f64,
        previous_samples: usize,
        start: Instant,
    ) -> FitLog<'_> {
        FitLog {
            log: self,
            cfg,
            start,
            last: start,
            previous_samples,
            lr,
        }
    }

    pub fn validation(self, report: &Value, ownership: bool) {
        if let Some(held) = report.get("overall") {
            let mut extra = String::new();
            for key in [
                "pairwiseAhead",
                "scorePDF",
                "scoreCDF",
                "scoreMarginPDF",
                "scoreMarginCDF",
                "score",
                "auxiliaryLoss",
            ] {
                if let Some(value) = held.get(key) {
                    let _ = write!(extra, "   {key}={}", number(value, 5));
                }
            }
            if ownership {
                let _ = write!(extra, "   ownership={}", number(&held["ownership"], 5));
            }
            self.line(format_args!(
                "Validation   rows={}   policy={}{}",
                held["rows"],
                number(&held["policy"], 5),
                extra
            ));
        } else {
            self.line(format_args!("Validation unavailable (no held-out rows)."));
        }
    }
}

impl FitLog<'_> {
    pub fn due(&self, steps: usize, draws: &Draws<'_>) -> bool {
        self.log.enabled()
            && steps < self.cfg.steps
            && draws.used < draws.limit
            && (steps == 1 || self.last.elapsed() >= self.log.interval)
    }

    pub fn report(&mut self, stats: &Diagnostics, draws: &Draws<'_>, finished: bool) {
        if !self.log.enabled() {
            return;
        }
        let Some(loss) = stats.loss else {
            return;
        };
        self.last = Instant::now();
        let seconds = self.start.elapsed().as_secs_f64();
        let (steps, rows) = (stats.steps, draws.used);
        let (phase, remaining) = if finished {
            ("complete", String::new())
        } else {
            let fraction =
                (steps as f64 / self.cfg.steps as f64).max(rows as f64 / draws.limit as f64);
            ("progress", eta(seconds, fraction))
        };
        let mut heads = String::new();
        for name in [
            "policy",
            "pairwiseAheadLoss",
            "scorePDF",
            "scoreCDF",
            "scoreMarginPDF",
            "scoreMarginCDF",
            "score",
            "ownership",
            "auxiliaryLoss",
        ] {
            if name == "ownership" && self.cfg.ownership == 0. {
                continue;
            }
            if let Some(loss) = stats.head_loss(name) {
                let _ = write!(heads, "   {name}={loss:.5}");
            }
        }
        self.log.line(format_args!(
            "Training {phase}   steps={steps}/{}   rows={rows}/{}   total samples={}   lr={:.6e}   \
             loss={loss:.5}{heads}   elapsed={seconds:.2}s   rows/s={:.1}{remaining}",
            self.cfg.steps, draws.limit, self.previous_samples + rows, self.lr, rows as f64 / seconds
        ));
    }
}
