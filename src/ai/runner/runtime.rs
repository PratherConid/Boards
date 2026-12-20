//! Execution limits are independent of a recorded game or a training run's identity.
use super::options::number;
use crate::Result;

#[derive(Clone)]
pub struct Runtime {
    pub workers: usize,
    pub python: String,
    pub device: String,
    pub slots: usize,
    pub batch_size: usize,
    pub wait_us: u64,
    pub cache_mib: usize,
    pub batch_mib: usize,
    pub inference_timeout_ms: Option<std::num::NonZeroU64>,
}

impl Default for Runtime {
    fn default() -> Self {
        Self {
            workers: 2,
            python: "python".into(),
            device: "cpu".into(),
            slots: 1,
            batch_size: 32,
            wait_us: 0,
            cache_mib: 64,
            batch_mib: 32,
            inference_timeout_ms: None,
        }
    }
}

impl Runtime {
    pub fn set(&mut self, key: &str, value: String) -> Result<()> {
        match key {
            "--workers" => self.workers = number(&value)?,
            "--python" => self.python = value,
            "--device" if matches!(value.as_str(), "cpu" | "cuda") => self.device = value,
            "--device" => return Err("Choose --device cpu or cuda.".into()),
            "--games-per-worker" => self.slots = number(&value)?,
            "--batch-size" => self.batch_size = number(&value)?,
            "--wait-us" => self.wait_us = number(&value)?,
            "--cache-mib" => self.cache_mib = number(&value)?,
            "--batch-mib" => self.batch_mib = number(&value)?,
            "--inference-timeout-ms" => self.inference_timeout_ms = Some(number(&value)?),
            _ => return Err(format!("Unknown option {key}.")),
        }
        Ok(())
    }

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
