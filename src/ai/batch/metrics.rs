use super::{Limits, Pending};
use crate::ai::tensors::StaticInputs;
use serde::Serialize;
use std::{collections::BTreeMap, time::Instant};

#[derive(Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Metrics {
    batches: u64,
    evaluated: u64,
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
    workers: Vec<WorkerReport>,
    capacity: usize,
    batch_limit: usize,
    batch_byte_limit: usize,
    mean_batch: Option<f64>,
    mean_queue_us: Option<f64>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct WorkerReport {
    device: String,
    batches: u64,
    evaluated: u64,
    forward_us: u64,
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
        for dest in &batch.replies {
            self.queue_us += start.duration_since(dest.queued).as_micros() as u64;
        }
    }
}

impl Report {
    // Merge once, after joining the workers. Recording a batch takes no shared lock.
    pub(super) fn new(limits: &Limits, results: Vec<(String, Metrics)>) -> Self {
        let mut total = Metrics::default();
        let mut workers = Vec::with_capacity(results.len());
        for (device, m) in results {
            workers.push(WorkerReport {
                device,
                batches: m.batches,
                evaluated: m.evaluated,
                forward_us: m.forward_us,
            });
            total.batches += m.batches;
            total.evaluated += m.evaluated;
            total.largest_batch = total.largest_batch.max(m.largest_batch);
            total.largest_batch_bytes = total.largest_batch_bytes.max(m.largest_batch_bytes);
            for (size, count) in m.batch_sizes {
                *total.batch_sizes.entry(size).or_default() += count;
            }
            total.input_bytes += m.input_bytes;
            total.vertices += m.vertices;
            total.directed_edges += m.directed_edges;
            total.grid_cells += m.grid_cells;
            total.queue_us += m.queue_us;
            total.forward_us += m.forward_us;
        }
        Self {
            workers,
            capacity: limits.capacity,
            batch_limit: limits.batch_size,
            batch_byte_limit: limits.batch_bytes,
            mean_batch: ratio(total.evaluated, total.batches),
            mean_queue_us: ratio(total.queue_us, total.evaluated),
            metrics: total,
        }
    }
}
