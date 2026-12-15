use super::Options;
use crate::{
    ai::{
        batch,
        model::{Inference, Metrics, Model},
        registry::Descriptor,
        Backend, Evaluate, Registry,
    },
    GameOperation, Result,
};
use std::thread::JoinHandle;

pub(super) struct Catalog;
impl GameOperation for Catalog {
    type Output = Vec<Descriptor>;

    fn apply<G: Evaluate>(self, game: G) -> Result<Self::Output> {
        Ok(Registry::new(&game)?.descriptors())
    }
}

pub(super) struct Player {
    /// None is the runner's generic random opponent, independent of game registrations.
    pub id: Option<&'static str>,
    pub backend: Backend,
}

pub(super) enum Service {
    Builtin(&'static str),
    Random,
    Shared(&'static str, batch::Client, JoinHandle<Metrics>),
    Local(&'static str, Model),
}

pub(super) fn load(
    path: &str,
    entries: &[Descriptor],
    id: Option<&str>,
) -> Result<(&'static str, Model)> {
    let data = std::fs::read(path).map_err(|e| format!("Cannot read {path}: {e}"))?;
    let weights: serde_json::Value = serde_json::from_slice(&data).map_err(|e| e.to_string())?;
    let entry = entries
        .iter()
        .find(|entry| match id {
            Some(id) => entry.id == id,
            None => entry.encoder.is_some() && entry.encoder == weights["encoder"].as_str(),
        })
        .ok_or("No matching evaluator for this checkpoint.")?;
    Ok((entry.id, entry.model()?.load(weights)?))
}

impl Service {
    pub fn new(name: &str, o: &Options, entries: &[Descriptor]) -> Result<Self> {
        if name == "default" {
            return Ok(Self::Builtin(entries[0].id));
        }
        if let Some(entry) = entries.iter().find(|entry| entry.id == name) {
            if entry.encoder.is_some() {
                return Err(format!("Use {name}=PATH to specify a checkpoint."));
            }
            return Ok(Self::Builtin(entry.id));
        }
        let (id, path) = match name.split_once('=') {
            Some((id, path)) => (Some(id), path),
            None if name.ends_with(".json") => (None, name),
            None => return Err(format!("Unknown evaluator '{name}' for this game.")),
        };
        let (id, model) = load(path, entries, id)?;
        if o.batch {
            let (client, thread) = batch::serve(Inference::new(model, 524288), o.workers);
            Ok(Self::Shared(id, client, thread))
        } else {
            Ok(Self::Local(id, model))
        }
    }

    pub fn player(&self) -> Player {
        let (id, backend) = match self {
            Self::Shared(id, client, _) => (*id, Backend::Shared(client.clone())),
            Self::Local(id, model) => (*id, Backend::local(model.clone())),
            Self::Builtin(id) => (*id, Backend::None),
            Self::Random => {
                return Player {
                    id: None,
                    backend: Backend::None,
                }
            }
        };
        Player {
            id: Some(id),
            backend,
        }
    }
}
