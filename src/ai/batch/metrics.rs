use super::{Limits, Pending};
use crate::ai::tensors::StaticInputs;
use serde::Serialize;
use std::{collections::BTreeMap, time::Instant};

#[derive(Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Metrics {
    batches: u64,
    evaluated: u64,
    pub(super) hits: u64,
    pub(super) merged: u64,
    largest_batch: usize,
    largest_batch_bytes: usize,
    batch_sizes: BTreeMap<usize, u64>,
    input_bytes: u64,
    vertices: u64,
    directed_edges: u64,
    grid_cells: u64,
    queue_us: u64,
    forward_us: u64,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Report {
    #[serde(flatten)]
    metrics: Metrics,
    capacity: usize,
    batch_limit: usize,
    batch_byte_limit: usize,
    cache_byte_limit: usize,
    wait_us: u128,
    requests: u64,
    mean_batch: Option<f64>,
    mean_queue_us: Option<f64>,
    hit_fraction: Option<f64>,
    merge_fraction: Option<f64>,
}

fn ratio(total: u64, count: u64) -> Option<f64> {
    (count > 0).then(|| total as f64 / count as f64)
}

impl Metrics {
    pub(super) fn completed(&mut self, batch: &Pending, start: Instant) {
        self.forward_us += start.elapsed().as_micros() as u64;
        let n = batch.inputs.len();
        self.batches += 1;
        self.evaluated += n as u64;
        *self.batch_sizes.entry(n).or_default() += 1;
        self.largest_batch = self.largest_batch.max(n);
        self.largest_batch_bytes = self.largest_batch_bytes.max(batch.bytes);
        self.input_bytes += batch.bytes as u64;
        for input in &batch.inputs {
            self.vertices += input.vertices() as u64;
            match input.topology.inputs() {
                StaticInputs::Graph { sources, .. } => self.directed_edges += sources.len() as u64,
                StaticInputs::Grid(grid) => self.grid_cells += grid.cells as u64,
            }
        }
        for dest in batch.replies.iter().flatten() {
            self.queue_us += start.duration_since(dest.queued).as_micros() as u64;
        }
    }

    pub(super) fn report(self, limits: &Limits) -> Report {
        let waiting = self.evaluated + self.merged;
        let requests = waiting + self.hits;
        Report {
            capacity: limits.capacity,
            batch_limit: limits.batch_size,
            batch_byte_limit: limits.batch_bytes,
            cache_byte_limit: limits.cache_bytes,
            wait_us: limits.wait.as_micros(),
            requests,
            mean_batch: ratio(self.evaluated, self.batches),
            mean_queue_us: ratio(self.queue_us, waiting),
            hit_fraction: ratio(self.hits, requests),
            merge_fraction: ratio(self.merged, requests),
            metrics: self,
        }
    }
}
