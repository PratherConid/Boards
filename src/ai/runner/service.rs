use super::{decision::Strategy, external, lineup::Selection, record::Teacher, Options};
use crate::{
    ai::{
        batch,
        python::{Model, Predictor},
        task::Port,
        tensors::Input,
        Evaluate, PlayerOptions, Registry, Utility,
    },
    Result,
};
use serde_json::{json, Value};
use std::{path::PathBuf, sync::Arc};

/// Search threads borrow the same service. Only neural players own a pool.
pub(super) enum Service {
    Native {
        selection: Selection,
        network: Option<Network>,
    },
    External(Box<dyn external::Engine>),
}

pub(super) struct Network {
    model: Arc<Model>,
    pool: batch::Pool,
}

#[derive(Clone, Debug, PartialEq)]
pub enum PlayerSpec {
    Native {
        target: NativeTarget,
        search: Option<PlayerOptions>,
    },
    External(external::Program),
}

#[derive(Clone, Debug, PartialEq)]
pub enum NativeTarget {
    Named(String),
    Network {
        evaluator: Option<String>,
        path: PathBuf,
        label: String,
    },
}

impl PlayerSpec {
    pub fn checkpoint(root: &std::path::Path, label: String, search: PlayerOptions) -> Self {
        let target = NativeTarget::Network {
            evaluator: None,
            path: root.join(&label),
            label,
        };
        Self::Native {
            target,
            search: Some(search),
        }
    }

    pub fn parse(name: &str, search: Option<PlayerOptions>) -> Self {
        let target = match name.split_once('=') {
            Some((id, path)) if !id.contains(['/', '\\', ':']) => NativeTarget::Network {
                evaluator: Some(id.into()),
                path: path.into(),
                label: path.into(),
            },
            _ if name.ends_with(".pt") || name.ends_with(".onnx") => NativeTarget::Network {
                evaluator: None,
                path: name.into(),
                label: name.into(),
            },
            _ => NativeTarget::Named(name.into()),
        };
        Self::Native { target, search }
    }
}

impl Service {
    pub fn new(player: &PlayerSpec, options: &Options) -> Result<Self> {
        let o = &options.runtime;
        let (target, search) = match player {
            PlayerSpec::External(program) => return program.start(options).map(Self::External),
            PlayerSpec::Native { target, search } => (target, search.clone()),
        };
        let (id, path, label) = match target {
            NativeTarget::Network {
                evaluator,
                path,
                label,
            } => (evaluator, path, label),
            NativeTarget::Named(name) => {
                return Ok(Self::Native {
                    selection: Selection::named(name, search),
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
            search,
            encoder: Some(model.spec.contract.encoder.clone()),
        };
        let workers = predictors.into_iter().map(|(device, mut predictor)| {
            let model = model.clone();
            (device, move |inputs: &[Arc<Input>]| {
                predictor.forward(&model, inputs)
            })
        });
        let pool = batch::Pool::start(options.batch_limits(), workers)?;
        Ok(Self::Native {
            selection,
            network: Some(Network { model, pool }),
        })
    }

    pub fn spec(&self) -> Option<&super::ModelSpec> {
        match self {
            Self::Native {
                network: Some(network),
                ..
            } => Some(&network.model.spec),
            _ => None,
        }
    }

    pub fn bind<G: Evaluate>(
        &self,
        game: &G,
        registry: &Registry<G>,
        utility: &G::Utility,
        training: bool,
    ) -> Result<(Strategy<'_, G>, Teacher)> {
        let (selection, network) = match self {
            Self::External(engine) => {
                return Ok((
                    Strategy::External(engine.bind(game.metadata())?),
                    Teacher::External {
                        protocol: engine.protocol().into(),
                        model: engine.model().into(),
                    },
                ))
            }
            Self::Native { selection, network } => (selection, network),
        };
        if let Some(sampler) = selection.sampler(game, training)? {
            return Ok((
                Strategy::Sample(sampler),
                Teacher::Sample {
                    algorithm: sampler.id.into(),
                },
            ));
        }
        let player = selection.resolve_mcts(registry)?;
        let binding = player.entry.prepare(game, self.spec())?;
        let port = network.as_ref().map(|n| Port::Batch(n.pool.queue.clone()));
        let evaluator = binding.scorer(game, port, utility.clone())?;
        let model_utility = (&evaluator.utility != utility).then(|| evaluator.utility.settings());
        if training && model_utility.is_some() {
            return Err("The self-play model and the game use different utility settings.".into());
        }
        let identity = player.teacher(model_utility);
        Ok((
            Strategy::Mcts {
                evaluator,
                settings: player.search,
            },
            identity,
        ))
    }

    pub fn finish(self) -> Result<Option<Value>> {
        let (selection, Network { model, pool }) = match self {
            Self::Native {
                selection,
                network: Some(network),
            } => (selection, network),
            Self::Native { network: None, .. } => return Ok(None),
            Self::External(engine) => return engine.finish().map(|()| None),
        };
        let stats = pool.finish()?;
        let mut value = json!(stats);
        value["model"] = json!(selection.model);
        value["runtime"] = json!(model.runtime);
        Ok(Some(value))
    }
}
