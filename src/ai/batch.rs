//! One bounded FIFO per model. Searches enqueue at most one request per game.
//! Workers take ready rows under the queue lock and evaluate outside it.
mod metrics;
#[cfg(test)]
mod tests;

use super::tensors::{Input, Prediction};
use crate::Result;
use metrics::{Metrics, Report};
use std::{
    collections::VecDeque,
    sync::{mpsc::SyncSender, Arc, Condvar, Mutex},
    thread::{self, JoinHandle},
    time::Instant,
};

type Output = Result<Arc<Prediction>>;
pub type Reply = (usize, Output);

pub struct Limits {
    pub capacity: usize,
    pub batch_size: usize,
    pub batch_bytes: usize,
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
    bytes: usize,
    reply: Destination,
}

pub struct Queue {
    limits: Limits,
    jobs: Mutex<Option<VecDeque<Job>>>,
    ready: Condvar,
}

/// A row always has exactly one destination, even for identical inputs.
struct Pending {
    inputs: Vec<Arc<Input>>,
    replies: Vec<Destination>,
    bytes: usize,
}

impl Queue {
    fn new(limits: Limits) -> Self {
        Self {
            limits,
            jobs: Mutex::new(Some(VecDeque::new())),
            ready: Condvar::new(),
        }
    }

    pub fn submit(&self, slot: usize, input: Arc<Input>, tx: &SyncSender<Reply>) -> Result<()> {
        let bytes = input.packed_bytes();
        if bytes > self.limits.batch_bytes {
            return Err("One input exceeds the inference memory budget. Raise --batch-mib.".into());
        }
        let mut lock = self.jobs.lock().unwrap();
        let jobs = lock.as_mut().ok_or("Inference queue closed.")?;
        // Each destination is a slot in a search worker's bounded reply channel.
        debug_assert!(jobs.len() < self.limits.capacity);
        jobs.push_back(Job {
            input,
            bytes,
            reply: Destination {
                slot,
                tx: Some(tx.clone()),
                queued: Instant::now(),
            },
        });
        drop(lock);
        self.ready.notify_one();
        Ok(())
    }

    fn gather(&self) -> Option<Pending> {
        let lock = self.jobs.lock().unwrap();
        let mut lock = self
            .ready
            .wait_while(lock, |q| q.as_ref().is_some_and(VecDeque::is_empty))
            .unwrap();
        let jobs = lock.as_mut()?;
        let size = self.limits.batch_size.min(jobs.len());
        let mut batch = Pending {
            inputs: Vec::with_capacity(size),
            replies: Vec::with_capacity(size),
            bytes: 0,
        };
        for _ in 0..size {
            if jobs[0].bytes > self.limits.batch_bytes - batch.bytes {
                break; // Leave the head in place for the next worker.
            }
            let job = jobs.pop_front().unwrap();
            batch.bytes += job.bytes;
            batch.inputs.push(job.input);
            batch.replies.push(job.reply);
        }
        Some(batch)
    }

    fn close(&self) {
        let pending = self.jobs.lock().unwrap().take();
        self.ready.notify_all();
        drop(pending); // Wake outstanding searches outside the queue lock.
    }
}

pub struct Pool {
    pub queue: Arc<Queue>,
    threads: Vec<(String, JoinHandle<Result<Metrics>>)>,
}

impl Pool {
    pub fn start<F>(limits: Limits, workers: impl IntoIterator<Item = (String, F)>) -> Result<Self>
    where
        F: FnMut(&[Arc<Input>]) -> Result<Vec<Arc<Prediction>>> + Send + 'static,
    {
        let mut pool = Self {
            queue: Arc::new(Queue::new(limits)),
            threads: Vec::new(),
        };
        for (device, forward) in workers {
            let worker = Worker(pool.queue.clone());
            let handle = thread::Builder::new()
                .spawn(move || worker.run(forward))
                .map_err(|e| format!("Cannot start inference worker: {e}"))?;
            pool.threads.push((device, handle));
        }
        if pool.threads.is_empty() {
            return Err("An inference pool needs at least one worker.".into());
        }
        Ok(pool)
    }

    pub fn finish(mut self) -> Result<Report> {
        self.queue.close();
        let mut stats = Vec::new();
        while let Some((device, thread)) = self.threads.pop() {
            stats.push((
                device,
                thread.join().map_err(|_| "Inference worker panicked.")??,
            ));
        }
        stats.reverse();
        Ok(Report::new(&self.queue.limits, stats))
    }
}

impl Drop for Pool {
    fn drop(&mut self) {
        // Also reap every backend on a failed startup or an interrupted collection.
        self.queue.close();
        for (_, thread) in self.threads.drain(..) {
            let _ = thread.join();
        }
    }
}

struct Worker(Arc<Queue>);

impl Drop for Worker {
    fn drop(&mut self) {
        // A failed or panicking worker stops the whole model, including idle peers.
        self.0.close();
    }
}

impl Worker {
    fn run(
        self,
        mut forward: impl FnMut(&[Arc<Input>]) -> Result<Vec<Arc<Prediction>>>,
    ) -> Result<Metrics> {
        let mut stats = Metrics::default();
        while let Some(batch) = self.0.gather() {
            let start = Instant::now();
            let outputs = match forward(&batch.inputs) {
                Ok(values) if values.len() == batch.inputs.len() => values,
                result => {
                    let error = result
                        .err()
                        .unwrap_or_else(|| "Missing batch predictions.".into());
                    for reply in batch.replies {
                        reply.send(Err(error.clone()));
                    }
                    return Err(error);
                }
            };
            stats.completed(&batch, start);
            for (reply, value) in batch.replies.into_iter().zip(outputs) {
                reply.send(Ok(value));
            }
        }
        Ok(stats)
    }
}
