use super::{
    python::{Model, Python},
    Options,
};
use crate::{
    ai::{batch, registry::Descriptor, Evaluate, Registry},
    GameOperation, Result,
};
use serde_json::{json, Value};
use std::{sync::Arc, time::Duration};

pub(super) struct Catalog;
impl GameOperation for Catalog {
    type Output = Vec<Descriptor>;

    fn apply<G: Evaluate>(self, game: G) -> Result<Self::Output> {
        Ok(Registry::new(&game)?.descriptors())
    }
}

#[derive(Clone)]
pub(super) struct Player {
    pub id: &'static str,
    pub model: Option<Arc<Model>>,
    pub client: Option<batch::Client>,
}

pub(super) struct Service {
    pub player: Player,
    worker: Option<batch::Worker>,
}

impl Service {
    pub fn new(name: &str, o: &Options, entries: &[Descriptor]) -> Result<Self> {
        let entry = if name == "default" {
            entries.first()
        } else {
            entries.iter().find(|e| e.id == name)
        };
        if let Some(entry) = entry {
            if entry.encoder.is_some() {
                return Err(format!("Use {name}=PATH to specify a checkpoint."));
            }
            return Ok(Self {
                player: Player {
                    id: entry.id,
                    model: None,
                    client: None,
                },
                worker: None,
            });
        }
        let (id, path) = match name.split_once('=') {
            Some((id, path)) => (Some(id), path),
            None if name.ends_with(".pt") || name.ends_with(".onnx") => (None, name),
            None => return Err(format!("Unknown evaluator '{name}' for this game.")),
        };
        let (mut runtime, model) = Python::start(&o.python, path, &o.device)?;
        let model = Arc::new(model);
        let keys = model.contract.keys();
        let entry = entries
            .iter()
            .find(|e| {
                id.is_none_or(|id| id == e.id)
                    && e.key.as_ref().is_some_and(|key| keys.contains(key))
            })
            .ok_or("No matching evaluator for this model and configuration.")?;
        let capacity = o.slots * o.workers;
        let limits = batch::Limits {
            capacity,
            batch_size: o.batch_size.min(capacity),
            wait: Duration::from_micros(o.wait_us),
            cache_bytes: o.cache_mib << 20,
            batch_bytes: o.batch_mib << 20,
        };
        let backend = Arc::clone(&model);
        let (client, worker) =
            batch::serve(limits, move |inputs| runtime.forward(&backend, inputs));
        Ok(Self {
            player: Player {
                id: entry.id,
                model: Some(model),
                client: Some(client),
            },
            worker: Some(worker),
        })
    }

    pub fn finish(mut self) -> Result<Option<Value>> {
        let Some(worker) = self.worker.take() else {
            return Ok(None);
        };
        self.player.client.take();
        let stats = worker.join().map_err(|_| "Evaluator failed.")??;
        let model = self.player.model.as_ref().unwrap();
        let mut value = json!(stats);
        value["model"] = json!(model.digest);
        value["runtime"] = json!(model.runtime);
        value["device"] = json!(model.device);
        Ok(Some(value))
    }
}

impl Drop for Service {
    fn drop(&mut self) {
        // Also close Python when a worker, model selection or file creation failed.
        if let Some(worker) = self.worker.take() {
            self.player.client.take();
            let _ = worker.join();
        }
    }
}
