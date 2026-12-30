//! Each source starts fresh from one generator or continues a recorded branch.
use super::streams::Streams;
use crate::{
    event::RuleEvent,
    game_generator::{GameConfig, GameConfigGenerator},
    Result,
};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::path::Path;

/// Resolve relative filenames once. Saved runs contain complete declarations.
pub(super) fn read_config(path: &Path) -> Result<Value> {
    let mut config: Value = super::read_json(path)?;
    for pointer in ["/sources", "/evaluation/sources"] {
        let Some(sources) = config.pointer_mut(pointer).and_then(Value::as_array_mut) else {
            continue;
        };
        for source in sources {
            for key in ["gameConfigGenerator", "savedGame"] {
                if let Some(name) = source[key].as_str() {
                    source[key] = super::read_json(&path.with_file_name(name))?;
                }
            }
        }
    }
    Ok(config)
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct Declaration {
    #[serde(flatten)]
    pub input: Input,
    #[serde(default = "unit_weight")]
    pub weight: usize,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Input {
    GameConfigGenerator(Value),
    SavedGame(Value),
}

#[derive(Clone, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Origin {
    pub source: usize,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub head: Option<usize>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub generator: Option<crate::generated::Origin>,
}

#[derive(Clone)]
pub struct Opening {
    pub config: GameConfig,
    pub setup: Setup,
}

#[derive(Clone)]
pub struct Setup {
    pub origin: Origin,
    pub branch: Vec<RuleEvent>,
    pub rules: Option<usize>,
}

impl Origin {
    pub fn board_seed(&self) -> Option<u64> {
        self.generator.as_ref()?.program.seed.map(u64::from)
    }

    pub fn failure(&self, seed: u64, error: String) -> String {
        let source = self.source;
        match self.board_seed() {
            Some(board) => format!("Source {source}, run seed {seed}, Cleg seed {board}: {error}"),
            None => format!("Source {source}, run seed {seed}: {error}"),
        }
    }
}

pub enum Source {
    Fresh(GameConfigGenerator),
    Saved { record: Value, rules: usize },
}

fn unit_weight() -> usize {
    1
}

impl Declaration {
    pub fn single(input: Value) -> Self {
        let input = if input.get("tree").is_some() {
            Input::SavedGame(input)
        } else {
            Input::GameConfigGenerator(input)
        };
        Self {
            input,
            weight: unit_weight(),
        }
    }

    pub fn prepare(&self) -> Result<Source> {
        Ok(match &self.input {
            Input::GameConfigGenerator(value) => {
                Source::Fresh(GameConfigGenerator::read(value.clone())?)
            }
            Input::SavedGame(record) => {
                if record["version"] != 1 || record["actionVersion"] != 1 {
                    return Err("Unsupported Boards record or action version.".into());
                }
                let rules = serde_json::from_value(record["rulesVersion"].clone())
                    .map_err(|_| "Missing rules version.")?;
                Source::Saved {
                    record: record.clone(),
                    rules,
                }
            }
        })
    }
}

impl Source {
    /// Both standalone and promotion matches reverse exactly two seats.
    pub fn check_pairing(&self) -> Result<()> {
        struct TwoSeats;
        impl crate::GameOperation for TwoSeats {
            type Output = bool;
            fn apply<G: crate::ai::Evaluate>(self, game: G) -> Result<bool> {
                Ok(game.info().seats.len() == 2)
            }
        }
        let paired = match self {
            Source::Fresh(g) => g.always_two_seats(),
            Source::Saved { record, .. } => crate::with_game(record["config"].clone(), TwoSeats)?,
        };
        if !paired {
            return Err("Paired matches require exactly two seats in every rule alternative. Use a two-seat source or set evaluation.sources separately for training.".into());
        }
        Ok(())
    }

    pub(super) fn game(&self) -> Result<&str> {
        match self {
            Source::Fresh(g) => Ok(g.game()),
            Source::Saved { record, .. } => record["config"]["game"]
                .as_str()
                .ok_or_else(|| "Missing saved game ID.".into()),
        }
    }

    /// Describing a source never needs a branch selection or a random stream.
    pub fn describe(&self, request: crate::ai::ModelRequest<'_>) -> Result<crate::ai::Contract> {
        match self {
            Self::Fresh(g) => g.describe(request),
            Self::Saved { record, .. } => crate::with_game(record["config"].clone(), request),
        }
    }

    pub fn resolve(
        &self,
        source: usize,
        streams: &Streams,
        branch: Option<usize>,
    ) -> Result<Opening> {
        let mut origin = Origin {
            source,
            head: None,
            generator: None,
        };
        match self {
            Source::Saved { record, rules } => {
                let head = branch
                    .or_else(|| record["head"].as_u64().and_then(|n| n.try_into().ok()))
                    .ok_or("Choose a starting node.")?;
                origin.head = Some(head);
                Ok(Opening {
                    config: GameConfig::Saved(record["config"].clone()),
                    setup: Setup {
                        origin,
                        branch: path(record, head)?,
                        rules: Some(*rules),
                    },
                })
            }
            Source::Fresh(generator) => {
                if branch.is_some() {
                    return Err("A branch needs a saved game tree.".into());
                }
                let (config, provenance) =
                    generator.draw(streams.setup_seeds(), |path| streams.shared(path))?;
                origin.generator = provenance;
                Ok(Opening {
                    config,
                    setup: Setup {
                        origin,
                        branch: vec![],
                        rules: None,
                    },
                })
            }
        }
    }
}

fn path(input: &Value, mut head: usize) -> Result<Vec<RuleEvent>> {
    let nodes = input["tree"]["nodes"]
        .as_array()
        .ok_or("Missing record tree.")?;
    if head > nodes.len() {
        return Err("Unknown starting node.".into());
    }
    let mut events = Vec::new();
    while head != 0 {
        let node = &nodes[head - 1];
        events.push(
            serde_json::from_value(node["event"].clone())
                .map_err(|e| format!("Invalid starting event at node {head}: {e}"))?,
        );
        head = node["parent"]
            .as_u64()
            .filter(|&n| n < head as u64)
            .ok_or("Invalid record parent.")? as usize;
    }
    events.reverse();
    Ok(events)
}
