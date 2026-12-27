//! Each OS thread owns local futures for its games, including non-Send
//! histories. The next ready slot may have received a prediction or a move.
use super::{
    driver::Round,
    play::{self, End, Live},
    record::Record,
    report::Start,
};
use crate::Result;
use futures::{executor::block_on, stream, TryStreamExt};
use std::{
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

fn run(round: &Round, parked: &mut Vec<Option<Live>>, records: &Output) -> Result<()> {
    parked.resize_with(round.options.runtime.slots, || None);
    // Resume parked games before drawing replacements, even for a small round.
    parked.sort_by_key(|slot| slot.is_none());
    block_on(
        stream::iter(parked.iter_mut().map(Ok)).try_for_each_concurrent(None, |slot| async move {
            while !round.stopping() {
                let live = if let Some(live) = slot.take() {
                    live
                } else {
                    let Some((index, setup)) = round.schedule.next(&round.options)? else {
                        break;
                    };
                    play::start(round, index, setup).map_err(|e| format!("Task {index}: {e}"))?
                };
                let index = live.record.index;
                let start = Start::at(&live.record);
                match live
                    .resume(round)
                    .await
                    .map_err(|e| format!("Task {index}: {e}"))?
                {
                    End::Finished(mut record) => {
                        round.account(&mut record, start)?;
                        if records.send(Ok(record)).is_err() {
                            break;
                        }
                    }
                    End::Paused(mut live) => {
                        round.account(&mut live.record, start)?;
                        *slot = Some(live);
                        break;
                    }
                }
            }
            Ok(())
        }),
    )
}
