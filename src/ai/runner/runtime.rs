//! Execution limits are independent of a recorded game or a training run's identity.
use crate::Result;
use std::num::NonZeroUsize;

#[derive(Clone, clap::Args)]
#[command(next_help_heading = "Execution")]
pub struct Runtime {
    /// Number of concurrent search workers.
    #[arg(long, default_value_t = 2)]
    pub workers: usize,
    /// Interpreter for PyTorch and ONNX workers.
    #[arg(long, default_value = "python", value_name = "PATH",
          value_parser = clap::builder::NonEmptyStringValueParser::new())]
    pub python: String,
    /// Training device and default inference device.
    #[arg(long, default_value = "cpu", value_parser = ["cpu", "cuda"])]
    pub device: String,
    /// Concurrent inference workers per neural model.
    #[arg(long, default_value = "1", value_name = "N")]
    pub nn_server_threads: NonZeroUsize,
    /// Visible CUDA indices for inference, assigned round-robin (e.g. 0,1).
    #[arg(long, value_delimiter = ',', value_name = "LIST")]
    pub selfplay_gpus: Vec<usize>,
    /// Concurrent games per worker. Timed matches always use one.
    #[arg(long = "games-per-worker", default_value_t = 1, value_name = "N")]
    pub slots: usize,
    /// Maximum inference batch size. The optimizer uses training.batch.
    #[arg(long, default_value_t = 32)]
    pub batch_size: usize,
    /// Maximum size of one packed inference batch in MiB.
    #[arg(long, default_value_t = 32)]
    pub batch_mib: usize,
    /// Deadline per model load, inference batch or external engine request, in milliseconds.
    #[arg(long)]
    pub inference_timeout_ms: Option<std::num::NonZeroU64>,
}

impl Runtime {
    pub fn inference_devices(&self) -> impl Iterator<Item = String> + '_ {
        (0..self.nn_server_threads.get()).map(|i| {
            if self.selfplay_gpus.is_empty() {
                self.device.clone()
            } else {
                let gpu = self.selfplay_gpus[i % self.selfplay_gpus.len()];
                format!("cuda:{gpu}")
            }
        })
    }

    pub fn validate_visible_devices(&self, visible: u64) -> Result<()> {
        if self.device == "cuda" && visible == 0 {
            return Err("No CUDA devices visible to the learner.".into());
        }
        for &gpu in &self.selfplay_gpus {
            if gpu as u64 >= visible {
                return Err(format!(
                    "--selfplay-gpus requested device {gpu}. Visible CUDA devices: {visible}."
                ));
            }
        }
        Ok(())
    }

    pub fn validate(&self) -> Result<()> {
        if !self.selfplay_gpus.is_empty() && self.device != "cuda" {
            return Err("--selfplay-gpus requires --device cuda.".into());
        }
        if self.nn_server_threads.get() < self.selfplay_gpus.len() {
            return Err(
                "--nn-server-threads must be at least the length of --selfplay-gpus.".into(),
            );
        }
        if self.workers == 0
            || self.slots == 0
            || self.slots.checked_mul(self.workers).is_none()
            || self.batch_size == 0
            || self.batch_mib == 0
            || self.batch_mib > usize::MAX >> 20
        {
            return Err(
                "Invalid worker count, queue capacity, batch size or memory budget.".into(),
            );
        }
        Ok(())
    }
}
