//! Interactive inference. The host assigns slots and keeps them pinned
//! until all predictions using the corresponding model have finished.
mod wire;

use super::{Hello, Model, Packed};
use crate::{
    ai::tensors::{Batch, Prediction},
    Result,
};
use std::{path::Path, sync::Arc, time::Duration};
use wire::Connection;

pub(crate) struct Server {
    connection: Connection,
    device: String,
}

pub(crate) struct Resident {
    server: Arc<Server>,
    slot: u64,
    model: Model,
}

impl Server {
    pub fn start(python: &str, script: &Path, device: String, concurrency: u32) -> Result<Self> {
        let child = super::spawn(
            python,
            script,
            &[
                "--device",
                &device,
                "--concurrency",
                &concurrency.to_string(),
            ],
        )?;
        let connection = Connection::start(child, Duration::from_secs(120));
        if connection.call(b'R', 0, vec![], device.len())? != device.as_bytes() {
            return Err("Unexpected inference device.".into());
        }
        Ok(Self { connection, device })
    }

    pub fn running(&self) -> bool {
        self.connection.running()
    }

    pub fn close(&self) {
        self.connection.close();
    }

    /// Load the exact bytes that discovery validated, even if the file has changed.
    pub fn load(self: &Arc<Self>, slot: u64, bytes: &[u8]) -> Result<Resident> {
        let reply = self.connection.call(b'L', slot, bytes.to_vec(), 16 << 20)?;
        let model = Hello::read(&reply, &self.device)?.validate()?;
        Ok(Resident {
            server: self.clone(),
            slot,
            model,
        })
    }
}

impl Resident {
    pub fn predict(&self, input: Batch) -> Result<Prediction> {
        let batch = Packed::single(input);
        let vertices = batch.counts.vertices;
        let mut request = vec![];
        let reply = self.model.encode(batch, &mut request)?;
        let data = self
            .server
            .connection
            .call(b'P', self.slot, request, reply.bytes)?;
        reply
            .decode(&data, [vertices].into_iter())?
            .pop()
            .ok_or_else(|| "Missing neural prediction.".into())
    }
}
