//! Each thread keeps its games local, including the rules' non-Send history.
//! One game has at most one pending prediction. The thread can advance other
//! slots while it waits, and parks unfinished games between rounds.
use super::{
    driver::Round,
    play::{self, End, Live},
    record::Record,
    report::Start,
};
use crate::{
    ai::{
        batch::Reply,
        task::{Request, Step, Task},
    },
    Result,
};
use std::{
    collections::VecDeque,
    sync::{
        mpsc::{sync_channel, SyncSender},
        Arc,
    },
    thread::{self, JoinHandle},
};

type Output = SyncSender<Result<Record>>;

struct Work {
    round: Arc<Round>,
    output: Output,
}

pub(super) struct Thread {
    work: Option<SyncSender<Work>>,
    handle: Option<JoinHandle<()>>,
}

impl Thread {
    pub fn start() -> Result<Self> {
        let (tx, rx) = sync_channel::<Work>(0);
        let handle = thread::Builder::new()
            .spawn(move || {
                let mut parked = Vec::new();
                while let Ok(Work { round, output }) = rx.recv() {
                    let result = run(&round, &mut parked, &output);
                    if result.is_err() {
                        round.stop();
                    } else {
                        round.return_worker(parked.iter().flatten().map(|live| &live.record));
                    }
                    drop(round);
                    if let Err(error) = result {
                        let _ = output.send(Err(error));
                        break;
                    }
                }
            })
            .map_err(|e| format!("Could not start search worker: {e}"))?;
        Ok(Self {
            work: Some(tx),
            handle: Some(handle),
        })
    }

    pub fn start_round(&self, round: Arc<Round>, output: Output) -> Result<()> {
        self.work
            .as_ref()
            .unwrap()
            .send(Work { round, output })
            .map_err(|_| "Search worker stopped.".into())
    }
}

impl Drop for Thread {
    fn drop(&mut self) {
        drop(self.work.take());
        if let Some(handle) = self.handle.take() {
            let _ = handle.join();
        }
    }
}

struct Actor<'a> {
    task: Task<'a, End>,
    index: usize,
    start: Start,
}

fn run(round: &Round, parked: &mut Vec<Option<Live>>, records: &Output) -> Result<()> {
    let o = &round.options;
    let n = o.runtime.slots;
    parked.resize_with(n, || None);
    let (tx, rx) = sync_channel::<Reply>(n);
    let mut waiting = std::iter::repeat_with(|| None)
        .take(n)
        .collect::<Vec<Option<(Actor<'_>, Request)>>>();
    // Resume before drawing replacements, even when the target is small.
    let mut available = (0..n)
        .filter(|&i| parked[i].is_some())
        .collect::<VecDeque<_>>();
    available.extend((0..n).filter(|&i| parked[i].is_none()));
    let mut pending = 0;
    loop {
        let (slot, mut actor) = if let Some(slot) = available.pop_front() {
            if round.stopping() {
                continue;
            }
            let live = if let Some(live) = parked[slot].take() {
                live
            } else {
                let Some((index, setup)) = round.schedule.next(o)? else {
                    continue;
                };
                play::start(round, index, &setup).map_err(|e| format!("Task {index}: {e}"))?
            };
            (
                slot,
                Actor {
                    index: live.record.index,
                    start: Start::at(&live.record),
                    task: live.resume(round),
                },
            )
        } else if pending > 0 {
            let (slot, prediction) = rx.recv().map_err(|_| "Missing inference reply.")?;
            let (actor, request) = waiting[slot]
                .take()
                .ok_or("No search waiting for this reply.")?;
            pending -= 1;
            request.answer(prediction.map_err(|e| format!("Task {}: {e}", actor.index))?);
            (slot, actor)
        } else {
            return Ok(());
        };
        match actor
            .task
            .advance()
            .map_err(|e| format!("Task {}: {e}", actor.index))?
        {
            Step::Done(End::Finished(mut record)) => {
                round.account(&mut record, actor.start)?;
                if records.send(Ok(record)).is_err() {
                    return Ok(());
                }
                available.push_back(slot);
            }
            Step::Done(End::Paused(mut live)) => {
                round.account(&mut live.record, actor.start)?;
                parked[slot] = Some(live);
            }
            Step::Evaluate(request) => {
                round.players[request.player]
                    .queue()?
                    .submit(slot, request.input.clone(), &tx)?;
                waiting[slot] = Some((actor, request));
                pending += 1;
            }
        }
    }
}
