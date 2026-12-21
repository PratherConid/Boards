use super::{
    python::{Model, Predictor},
    runtime::Runtime,
};
use crate::ai::batch;
use crate::Result;
use serde_json::{json, Value};
use std::{path::PathBuf, sync::Arc, time::Duration};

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

/// Only user-supplied strings use the CLI syntax. Native callers already
/// know whether they are passing a registry name or a checkpoint path.
#[derive(Clone, Debug, PartialEq)]
pub enum PlayerSpec {
    Named(String),
    Network {
        evaluator: Option<String>,
        path: PathBuf,
        label: String,
    },
}

impl PlayerSpec {
    pub fn checkpoint(root: &std::path::Path, label: String) -> Self {
        Self::Network {
            evaluator: None,
            path: root.join(&label),
            label,
        }
    }

    pub fn parse(name: &str) -> Self {
        match name.split_once('=') {
            Some((id, path)) if !id.contains(['/', '\\', ':']) => Self::Network {
                evaluator: Some(id.into()),
                path: path.into(),
                label: path.into(),
            },
            _ if name.ends_with(".pt") || name.ends_with(".onnx") => Self::Network {
                evaluator: None,
                path: name.into(),
                label: name.into(),
            },
            _ => Self::Named(name.into()),
        }
    }
}

impl Service {
    pub fn new(player: &PlayerSpec, o: &Runtime) -> Result<Self> {
        use super::lineup::Selection;
        let (id, path, label) = match player {
            PlayerSpec::Network {
                evaluator,
                path,
                label,
            } => (evaluator, path, label),
            PlayerSpec::Named(name) => {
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
        let path = path.to_str().ok_or("Non-UTF-8 checkpoint path.")?;
        let (mut runtime, model) =
            Predictor::start(&o.python, path, &o.device, o.inference_timeout_ms)?;
        let model = Arc::new(model);
        let selection = Selection {
            id: id.clone(),
            model: Some(label.clone()),
            encoder: Some(model.spec.contract.encoder.clone()),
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
        value["model"] = json!(self.player.selection.model);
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
