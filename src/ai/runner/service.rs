use super::{
    python::{Model, Python},
    Options,
};
use crate::ai::batch;
use crate::Result;
use serde_json::{json, Value};
use std::{sync::Arc, time::Duration};

#[derive(Clone)]
pub(super) struct Player {
    pub selection: super::lineup::Selection,
    pub model: Option<Arc<Model>>,
    pub client: Option<batch::Client>,
}

pub(super) struct Service {
    pub player: Player,
    worker: Option<batch::Worker>,
}

impl Service {
    pub fn new(name: &str, o: &Options) -> Result<Self> {
        use super::lineup::Selection;
        let (id, path) = match name.split_once('=') {
            Some((id, path)) => (Some(id), path),
            None if name.ends_with(".pt") || name.ends_with(".onnx") => (None, name),
            None => {
                return Ok(Self {
                    player: Player {
                        selection: Selection::named(name),
                        model: None,
                        client: None,
                    },
                    worker: None,
                })
            }
        };
        let (mut runtime, model) =
            Python::start(&o.python, path, &o.device, o.inference_timeout_ms)?;
        let model = Arc::new(model);
        let selection = Selection {
            id: id.map(str::to_owned),
            model: Some(model.digest.clone()),
            encoder: Some(model.contract.encoder.clone()),
        };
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
                selection,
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
