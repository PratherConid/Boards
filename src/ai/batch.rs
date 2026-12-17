//! A bounded queue for independent, sequential searches sharing one model.
//! Only inputs, reply channels and worker-local slot numbers cross threads.
use super::{
    predictions::Cache,
    tensors::{Input, Prediction},
};
use crate::Result;
use serde::Serialize;
use std::{
    collections::HashMap,
    sync::{
        mpsc::{sync_channel, Receiver, SyncSender},
        Arc,
    },
    thread::{self, JoinHandle},
    time::{Duration, Instant},
};

type Output = Result<Arc<Prediction>>;
pub type Reply = (usize, Output);
pub type Worker = JoinHandle<Result<Metrics>>;

pub struct Limits {
    pub capacity: usize,
    pub batch_size: usize,
    pub wait: Duration,
    pub cache_bytes: usize,
    pub batch_bytes: usize,
}

#[derive(Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Metrics {
    batches: u64,
    evaluated: u64,
    hits: u64,
    merged: u64,
    largest_batch: usize,
    largest_batch_bytes: usize,
    queue_us: u64,
    forward_us: u64,
}

struct Destination {
    slot: usize,
    tx: Option<SyncSender<Reply>>,
    queued: Instant,
}

impl Destination {
    fn send(mut self, result: Output) {
        let _ = self.tx.take().unwrap().send((self.slot, result));
    }
}

impl Drop for Destination {
    fn drop(&mut self) {
        // A dropped queue or a panicking backend must wake every waiter.
        if let Some(tx) = self.tx.take() {
            let _ = tx.send((self.slot, Err("Inference worker stopped.".into())));
        }
    }
}

struct Job {
    input: Arc<Input>,
    reply: Destination,
}

#[derive(Clone)]
pub struct Client {
    tx: SyncSender<Job>,
    batch_bytes: usize,
}

impl Client {
    pub fn submit(&self, slot: usize, input: Arc<Input>, tx: &SyncSender<Reply>) -> Result<()> {
        if input.packed_bytes() > self.batch_bytes {
            return Err("One input exceeds the inference memory budget. Raise --batch-mib.".into());
        }
        let reply = Destination {
            slot,
            tx: Some(tx.clone()),
            queued: Instant::now(),
        };
        self.tx
            .send(Job { input, reply })
            .map_err(|_| "Inference queue closed.".into())
    }
}

struct Pending {
    inputs: Vec<Arc<Input>>,
    slots: HashMap<Arc<Input>, usize>,
    replies: Vec<Vec<Destination>>,
    bytes: usize,
}

impl Pending {
    fn gather(
        rx: &Receiver<Job>,
        first: Job,
        limits: &Limits,
        cache: &Cache,
        stats: &mut Metrics,
    ) -> (Self, Option<Job>) {
        let mut batch = Self {
            inputs: vec![],
            slots: HashMap::new(),
            replies: vec![],
            bytes: 0,
        };
        let start = first.reply.queued;
        let mut waiting = 0;
        let mut job = Some(first);
        while let Some(Job { input, reply }) = job {
            if let Some(answer) = cache.get(&input) {
                reply.send(Ok(answer));
                stats.hits += 1;
            } else if let Some(&slot) = batch.slots.get(&input) {
                batch.replies[slot].push(reply);
                stats.merged += 1;
                waiting += 1;
            } else {
                let size = input.packed_bytes();
                if size > limits.batch_bytes - batch.bytes {
                    // This request fits in an empty batch. Keep its place in the queue.
                    return (batch, Some(Job { input, reply }));
                }
                waiting += 1;
                batch.bytes += size;
                batch.slots.insert(Arc::clone(&input), batch.inputs.len());
                batch.inputs.push(input);
                batch.replies.push(vec![reply]);
            }
            if waiting == limits.capacity
                || batch.inputs.len() == limits.batch_size
                || batch.bytes == limits.batch_bytes
            {
                break;
            }
            job = match rx.try_recv() {
                Ok(job) => Some(job),
                Err(_) if batch.inputs.is_empty() => break,
                Err(_) => limits
                    .wait
                    .checked_sub(start.elapsed())
                    .and_then(|wait| rx.recv_timeout(wait).ok()),
            };
        }
        (batch, None)
    }

    fn fail(self, message: &str) {
        for reply in self.replies.into_iter().flatten() {
            reply.send(Err(message.into()));
        }
    }
}

pub fn serve(
    limits: Limits,
    mut forward: impl FnMut(&[Arc<Input>]) -> Result<Vec<Arc<Prediction>>> + Send + 'static,
) -> (Client, Worker) {
    let (tx, rx) = sync_channel::<Job>(limits.capacity);
    let client = Client {
        tx,
        batch_bytes: limits.batch_bytes,
    };
    let worker = thread::spawn(move || {
        let mut stats = Metrics::default();
        let mut cache = Cache::new(limits.cache_bytes);
        let mut pending = None;
        while let Some(first) = pending.take().or_else(|| rx.recv().ok()) {
            let (batch, next) = Pending::gather(&rx, first, &limits, &cache, &mut stats);
            pending = next;
            if batch.inputs.is_empty() {
                continue;
            }
            let n = batch.inputs.len();
            let start = Instant::now();
            for dest in batch.replies.iter().flatten() {
                stats.queue_us += start.duration_since(dest.queued).as_micros() as u64;
            }
            let outputs = match forward(&batch.inputs) {
                Ok(values) if values.len() == n => values,
                result => {
                    let error = result
                        .err()
                        .unwrap_or_else(|| "Missing batch predictions.".into());
                    batch.fail(&error);
                    return Err(error);
                }
            };
            stats.forward_us += start.elapsed().as_micros() as u64;
            stats.batches += 1;
            stats.evaluated += n as u64;
            stats.largest_batch = stats.largest_batch.max(n);
            stats.largest_batch_bytes = stats.largest_batch_bytes.max(batch.bytes);
            for ((input, replies), value) in
                batch.inputs.into_iter().zip(batch.replies).zip(outputs)
            {
                cache.insert(input, Arc::clone(&value));
                for reply in replies {
                    reply.send(Ok(Arc::clone(&value)));
                }
            }
        }
        Ok(stats)
    });
    (client, worker)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::ai::tensors::{Features, Topology};

    fn input(n: usize) -> Arc<Input> {
        Arc::new(Input {
            features: Features {
                nodes: vec![0.; n],
                context: vec![],
            },
            topology: Arc::new(Topology::Graph {
                sources: vec![],
                targets: vec![],
                degree: vec![0; n],
            }),
        })
    }

    #[test]
    fn merging_and_memory_limits_preserve_reply_slots() {
        let (tx, rx) = sync_channel(3);
        let (answer, replies) = sync_channel(3);
        let limits = Limits {
            capacity: 3,
            batch_size: 3,
            wait: Duration::ZERO,
            cache_bytes: 0,
            batch_bytes: input(3).packed_bytes(),
        };
        let client = Client {
            tx,
            batch_bytes: limits.batch_bytes,
        };
        let mut metrics = Metrics::default();
        let cache = Cache::new(0);
        for (k, count) in [2, 2, 3].into_iter().enumerate() {
            client.submit(k, input(count), &answer).unwrap();
        }
        assert!(client.submit(3, input(4), &answer).is_err());
        let first = rx.recv().unwrap();
        let (batch, next) = Pending::gather(&rx, first, &limits, &cache, &mut metrics);
        assert_eq!((batch.inputs.len(), metrics.merged), (1, 1));
        assert_eq!(batch.bytes, input(2).packed_bytes());
        batch.fail("simulated failure");
        drop(next.unwrap());
        drop(answer);
        let responses = replies
            .into_iter()
            .map(|(i, r)| (i, r.unwrap_err()))
            .collect::<Vec<_>>();
        assert_eq!(responses.len(), 3);
        assert_eq!(responses[0], (0, "simulated failure".into()));
        assert_eq!(responses[1], (1, "simulated failure".into()));
        assert_eq!(responses[2], (2, "Inference worker stopped.".into()));
    }
}
