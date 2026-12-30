//! One set of search workers per training invocation. A round lends them the
//! current options and inference services, then waits for every search to stop
//! at a decision boundary before releasing the models.
use super::{
    plan::SearchPlan,
    record::Record,
    report::{Start, Totals},
    schedule::Schedule,
    worker, Options, Service,
};
use crate::Result;
use serde_json::Value;
use std::{
    collections::BTreeMap,
    io::Write,
    sync::{
        atomic::{AtomicBool, Ordering},
        mpsc::{sync_channel, RecvTimeoutError},
        Arc, Mutex,
    },
    time::{Duration, Instant},
};

#[derive(Default)]
struct Handoff {
    workers: usize,
    games: BTreeMap<usize, SearchPlan>,
}

pub(super) struct Round {
    pub options: Options,
    pub schedule: Schedule,
    pub players: Vec<Service>,
    totals: Mutex<Totals>,
    handoff: Mutex<Handoff>,
    stop: AtomicBool,
}

impl Round {
    pub fn new(mut options: Options) -> Result<Self> {
        options.prepare()?;
        let players = options
            .players()
            .map(|player| Service::new(player, &options))
            .collect::<Result<Vec<_>>>()?;
        for model in players.iter().filter_map(Service::spec) {
            super::check_sources(options.pool.sources_for(&options.plan), model)?;
            // A self-play game has one objective, including the final labels.
            // Matches can pit models with different objectives against each other.
            if !options.plan.paired() {
                model.check_utility(&options.utility)?;
                options.utility = model.utility.clone();
            }
        }
        let schedule = Schedule::new(&options)?;
        Ok(Self {
            totals: Mutex::new(Totals::new(players.len())),
            handoff: Mutex::default(),
            options,
            schedule,
            players,
            stop: AtomicBool::new(false),
        })
    }

    pub fn stopping(&self) -> bool {
        self.stop.load(Ordering::Relaxed)
    }
    pub fn stop(&self) {
        self.stop.store(true, Ordering::Relaxed);
    }

    /// Each worker must report back, including a worker with no live games.
    pub fn return_worker<'a>(&self, games: impl Iterator<Item = &'a Record>) {
        let mut handoff = self.handoff.lock().unwrap();
        handoff
            .games
            .extend(games.map(|r| (r.index, r.plan.clone())));
        handoff.workers += 1;
    }

    pub fn account(&self, record: &mut Record, start: Start) -> Result<()> {
        let mut totals = self.totals.lock().unwrap();
        totals.add(record, start)?;
        if totals.games >= self.options.tasks.target() {
            self.stop();
        }
        Ok(())
    }
}

#[derive(Default)]
pub(super) struct Driver {
    workers: Vec<worker::Thread>,
    pub parked: BTreeMap<usize, SearchPlan>,
}

impl Driver {
    /// Publish each complete line for recovery before admitting it to replay.
    pub fn generate(
        &mut self,
        options: Options,
        idle: Option<(Duration, &dyn Fn(usize))>,
        mut accept: impl FnMut(Record, &[u8]) -> Result<()>,
    ) -> Result<Value> {
        let started = Instant::now();
        let mut round = Round::new(options)?;
        let mut file = round
            .options
            .output
            .take()
            .map(super::options::Output::writer)
            .transpose()?;
        let round = Arc::new(round);
        let o = &round.options;
        if self.workers.is_empty() {
            for _ in 0..o.runtime.workers {
                self.workers.push(worker::Thread::start()?);
            }
        }
        let ready = Instant::now();
        let (tx, rx) = sync_channel(self.workers.len());
        for worker in &self.workers {
            worker.start_round(round.clone(), tx.clone())?;
        }
        drop(tx);
        let result = (|| {
            let mut line = Vec::new();
            let mut completed = 0;
            loop {
                let reply = if let Some((interval, report)) = idle {
                    match rx.recv_timeout(interval) {
                        Ok(reply) => reply,
                        Err(RecvTimeoutError::Timeout) => {
                            report(completed);
                            continue;
                        }
                        Err(RecvTimeoutError::Disconnected) => break,
                    }
                } else {
                    let Ok(reply) = rx.recv() else { break };
                    reply
                };
                let record = reply?;
                if let Some(writer) = &mut file {
                    line.clear();
                    serde_json::to_writer(&mut line, &record).map_err(|e| e.to_string())?;
                    line.push(b'\n');
                    writer
                        .write_all(&line)
                        .and_then(|_| writer.flush())
                        .map_err(|e| e.to_string())?;
                    accept(record, &line)?;
                }
                completed += 1;
            }

            Ok::<_, String>(completed)
        })();
        if result.is_err() {
            round.stop();
        }
        let completed = result?;
        let playing = ready.elapsed().as_secs_f64();
        if let Some(mut writer) = file {
            writer.flush().map_err(|e| e.to_string())?;
        }
        // Each worker releases its round before closing its last result sender.
        let round = Arc::try_unwrap(round).map_err(|_| "A search worker retained its round.")?;
        let mut metrics = Vec::new();
        for service in round.players {
            if let Some(report) = service.finish()? {
                metrics.push(report);
            }
        }
        let totals = round.totals.into_inner().unwrap();
        let handoff = round.handoff.into_inner().unwrap();
        if handoff.workers != self.workers.len()
            || completed != totals.games
            || completed < round.options.tasks.target()
        {
            return Err("Search workers stopped before completing the collection.".into());
        }
        let carried = self.parked.len();
        self.parked = handoff.games;
        let mut report = totals.report(
            &round.options,
            metrics,
            started.elapsed().as_secs_f64(),
            playing,
        );
        report["carriedIn"] = carried.into();
        report["inProgress"] = self.parked.len().into();
        Ok(report)
    }
}
