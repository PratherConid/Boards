//! Execution limits are independent of a recorded game or a training run's identity.
use crate::Result;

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
    /// Device for neural networks.
    #[arg(long, default_value = "cpu", value_parser = ["cpu", "cuda"])]
    pub device: String,
    /// Concurrent games per worker. Timed matches always use one.
    #[arg(long = "games-per-worker", default_value_t = 1, value_name = "N")]
    pub slots: usize,
    /// Maximum inference batch size. The optimizer uses training.batch.
    #[arg(long, default_value_t = 32)]
    pub batch_size: usize,
    /// Maximum time to gather an inference batch in microseconds.
    #[arg(long, default_value_t = 0)]
    pub wait_us: u64,
    /// Prediction cache per inference service in MiB. Set to zero to disable.
    #[arg(long, default_value_t = 64)]
    pub cache_mib: usize,
    /// Maximum size of one packed inference batch in MiB.
    #[arg(long, default_value_t = 32)]
    pub batch_mib: usize,
    /// Deadline for a model load or inference batch in milliseconds.
    #[arg(long)]
    pub inference_timeout_ms: Option<std::num::NonZeroU64>,
}

impl Runtime {
    pub fn validate(&self) -> Result<()> {
        if self.workers == 0
            || self.slots == 0
            || self.slots.checked_mul(self.workers).is_none()
            || self.batch_size == 0
            || self.batch_mib == 0
            || self.batch_mib > usize::MAX >> 20
            || self.cache_mib > usize::MAX >> 20
        {
            return Err(
                "Invalid worker count, queue capacity, batch size or memory budget.".into(),
            );
        }
        Ok(())
    }
}
