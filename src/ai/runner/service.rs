use super::runtime::Runtime;
use crate::{
    ai::{
        batch,
        python::{Model, Predictor},
        tensors::Input,
    },
    Result,
};
use serde_json::{json, Value};
use std::{path::PathBuf, sync::Arc};

/// Search threads borrow the same service. Only neural players own a pool.
pub(super) struct Service {
    pub selection: super::lineup::Selection,
    network: Option<Network>,
}

struct Network {
    model: Arc<Model>,
    pool: batch::Pool,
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
                    selection: Selection::named(name),
                    network: None,
                })
            }
        };
        let path = path.to_str().ok_or("Non-UTF-8 checkpoint path.")?;
        let (predictors, model) = Predictor::start(
            &o.python,
            &super::project_root().join("training/serve.py"),
            path,
            o.inference_devices(),
            o.inference_timeout_ms,
        )?;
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
            batch_bytes: o.batch_mib << 20,
        };
        let workers = predictors.into_iter().map(|(device, mut predictor)| {
            let model = model.clone();
            (device, move |inputs: &[Arc<Input>]| {
                predictor.forward(&model, inputs)
            })
        });
        let pool = batch::Pool::start(limits, workers)?;
        Ok(Self {
            selection,
            network: Some(Network { model, pool }),
        })
    }

    pub fn spec(&self) -> Option<&super::ModelSpec> {
        self.network.as_ref().map(|n| &n.model.spec)
    }

    pub fn queue(&self) -> Result<&batch::Queue> {
        let network = self.network.as_ref().ok_or("No inference worker.")?;
        Ok(&network.pool.queue)
    }

    pub fn finish(self) -> Result<Option<Value>> {
        let Some(Network { model, pool }) = self.network else {
            return Ok(None);
        };
        let stats = pool.finish()?;
        let mut value = json!(stats);
        value["model"] = json!(self.selection.model);
        value["runtime"] = json!(model.runtime);
        Ok(Some(value))
    }
}
