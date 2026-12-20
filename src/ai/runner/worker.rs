//! Cooperative scheduling within a worker lets the queue fill while one
//! search waits. An actor owns exactly one sequential MCTS and one reply slot.
use super::{play, record::Record, schedule::Schedule, Options, Player};
use crate::{
    ai::{
        batch::Reply,
        task::{Request, Step, Task},
    },
    Result,
};
use std::sync::mpsc::{sync_channel, SyncSender};

struct Waiting<'a> {
    task: Task<'a, Record>,
    request: Request,
    index: usize,
}

pub fn run(
    o: &Options,
    players: &[Player],
    schedule: &Schedule,
    records: &SyncSender<Result<Record>>,
) -> Result<()> {
    let (tx, rx) = sync_channel::<Reply>(o.runtime.slots);
    let mut slots = (0..o.runtime.slots)
        .map(|_| None)
        .collect::<Vec<Option<Waiting>>>();
    let mut available = (0..o.runtime.slots).collect::<Vec<_>>();
    let mut waiting = 0;
    loop {
        let (slot, index, mut task) = if let Some(slot) = available.pop() {
            let Some((index, setup)) = schedule.next(o)? else {
                continue;
            };
            let task =
                play::play(o, index, setup, players).map_err(|e| format!("Task {index}: {e}"))?;
            (slot, index, task)
        } else if waiting > 0 {
            let (slot, prediction) = rx.recv().map_err(|_| "Missing inference reply.")?;
            let actor = slots[slot]
                .take()
                .ok_or("No search waiting for this reply.")?;
            waiting -= 1;
            actor
                .request
                .answer(prediction.map_err(|e| format!("Task {}: {e}", actor.index))?);
            (slot, actor.index, actor.task)
        } else {
            return Ok(());
        };

        match task.advance().map_err(|e| format!("Task {index}: {e}"))? {
            Step::Done(record) => {
                if records.send(Ok(record)).is_err() {
                    return Ok(());
                }
                available.push(slot);
            }
            Step::Evaluate(request) => {
                let client = players[request.player]
                    .client
                    .as_ref()
                    .ok_or("No inference worker.")?;
                client.submit(slot, request.input.clone(), &tx)?;
                slots[slot] = Some(Waiting {
                    task,
                    request,
                    index,
                });
                waiting += 1;
            }
        }
    }
}
