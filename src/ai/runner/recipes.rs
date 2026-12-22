//! A source is a declared setup or a starting path in a saved game.
use crate::{event::RuleEvent, generated, Result};
use serde::{Deserialize, Serialize};
use serde_json::Value;

#[derive(Clone, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct Declaration {
    pub recipe: Value,
    #[serde(default = "unit_weight")]
    pub weight: usize,
    family: Option<String>,
}

#[derive(Clone, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Origin {
    pub source: usize,
    pub family: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub head: Option<usize>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub generator: Option<Value>,
}

#[derive(Clone, Serialize, Deserialize)]
pub struct Description {
    pub family: String,
}

pub struct Setup {
    pub config: Value,
    pub origin: Origin,
    pub branch: Vec<RuleEvent>,
    pub rules: Option<usize>,
}

fn check_family(family: &str) -> Result<()> {
    if family.is_empty() || family != family.trim() {
        return Err("Choose a nonempty family name without surrounding whitespace.".into());
    }
    Ok(())
}

impl Origin {
    pub fn board_seed(&self) -> Option<u64> {
        self.generator.as_ref()?["program"]["seed"].as_u64()
    }

    pub fn failure(&self, seed: u64, error: String) -> String {
        let source = self.source;
        match self.board_seed() {
            Some(board) => format!("Source {source}, run seed {seed}, Cleg seed {board}: {error}"),
            None => format!("Source {source}, run seed {seed}: {error}"),
        }
    }

    pub fn validate(&self) -> Result<()> {
        check_family(&self.family)
    }
}

pub struct Source {
    input: Value,
    family: String,
    saved_rules: Option<usize>,
}

fn unit_weight() -> usize {
    1
}

impl Declaration {
    pub fn single(recipe: Value) -> Self {
        Self {
            recipe,
            weight: unit_weight(),
            family: None,
        }
    }

    pub fn prepare(self, index: usize) -> Result<Source> {
        let input = self.recipe;
        let saved_rules = if input.get("tree").is_some() {
            if input["version"] != 1 || input["actionVersion"] != 1 {
                return Err("Unsupported Boards record or action version.".into());
            }
            Some(
                serde_json::from_value(input["rulesVersion"].clone())
                    .map_err(|_| "Missing rules version.")?,
            )
        } else {
            None
        };
        let family = self.family.unwrap_or_else(|| format!("source:{index}"));
        check_family(&family)?;
        Ok(Source {
            input,
            family,
            saved_rules,
        })
    }
}

pub(super) fn configuration(recipe: &Value) -> &Value {
    recipe.get("config").unwrap_or(recipe)
}

pub(super) fn game_id(recipe: &Value) -> Result<&str> {
    configuration(recipe)["game"]
        .as_str()
        .ok_or_else(|| "Missing source game.".into())
}

impl Source {
    pub(super) fn game(&self) -> Result<&str> {
        game_id(&self.input)
    }

    /// The catalog describes declared setups. It needs neither a branch
    /// selection nor the random streams used to instantiate a game.
    pub fn describe(
        &self,
        request: crate::ai::ModelRequest<'_>,
    ) -> Result<(crate::ai::Contract, Description)> {
        let input = &self.input;
        let contract = if self.saved_rules.is_none() && input["kind"] == "generated" {
            generated::describe(input, request)?
        } else {
            crate::with_game(configuration(input).clone(), request)?
        };
        let entry = Description {
            family: self.family.clone(),
        };
        Ok((contract, entry))
    }

    pub fn resolve(&self, source: usize, seeds: [u32; 2], branch: Option<usize>) -> Result<Setup> {
        let input = &self.input;
        let (config, head, events, generator) = if self.saved_rules.is_some() {
            let head = branch
                .or_else(|| input["head"].as_u64().and_then(|n| n.try_into().ok()))
                .ok_or("Choose a starting node.")?;
            (
                input["config"].clone(),
                Some(head),
                path(input, head)?,
                None,
            )
        } else if branch.is_some() {
            return Err("A branch needs a saved game tree.".into());
        } else if input["kind"] == "generated" {
            let (resolved, provenance) = generated::resolve(input, seeds[0], seeds[1])?;
            (resolved, None, vec![], Some(provenance))
        } else {
            (configuration(input).clone(), None, vec![], None)
        };
        let origin = Origin {
            source,
            family: self.family.clone(),
            head,
            generator,
        };
        Ok(Setup {
            config,
            origin,
            branch: events,
            rules: self.saved_rules,
        })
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
