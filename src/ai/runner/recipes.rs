//! A source supplies an auditable recipe, a sampling family and (for saved
//! games) a lineage shared by related trees. None depends on pool order.
use crate::{event::RuleEvent, generated, Result};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};

#[derive(Clone, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct Declaration {
    pub recipe: Value,
    #[serde(default = "unit_weight")]
    pub weight: usize,
    family: Option<String>,
    lineage: Option<String>,
}

#[derive(Clone, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Origin {
    pub source: usize,
    pub recipe: String,
    pub family: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub lineage: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub head: Option<usize>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub generator: Option<Value>,
}

#[derive(Clone, Serialize, Deserialize)]
pub struct Description {
    pub recipe: String,
    pub family: String,
    pub lineage: Option<String>,
}

pub struct Setup {
    pub config: Value,
    pub origin: Origin,
    pub branch: Vec<RuleEvent>,
    pub rules: Option<usize>,
}

pub fn digest(data: &Value) -> String {
    format!("{:x}", Sha256::digest(data.to_string().as_bytes()))
}

fn label(s: &str) -> bool {
    !s.is_empty() && s == s.trim()
}

impl Origin {
    pub fn validate(&self) -> Result<()> {
        if !label(&self.family)
            || self
                .family
                .strip_prefix("recipe:")
                .is_some_and(|id| id != self.recipe)
            || self
                .family
                .strip_prefix("tree:")
                .is_some_and(|id| Some(id) != self.lineage.as_deref())
            || self.recipe.len() != 64
            || !self.recipe.bytes().all(|b| b.is_ascii_hexdigit())
            || self.lineage.is_some() != self.head.is_some()
            || self.lineage.as_deref().is_some_and(|s| !label(s))
        {
            return Err("Invalid recipe, family or saved-game lineage.".into());
        }
        Ok(())
    }
}

struct Saved {
    lineage: String,
    rules: usize,
}

/// Compute identity once per pool. In particular, drawing a new continuation
/// must never rehash all the unplayed branches of the saved game.
pub struct Source {
    input: Value,
    recipe: String,
    family: String,
    saved: Option<Saved>,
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
            lineage: None,
        }
    }

    pub fn prepare(self) -> Result<Source> {
        let input = self.recipe;
        let (recipe, saved) = if input.get("tree").is_some() {
            if input["version"] != 1 || input["actionVersion"] != 1 {
                return Err("Unsupported Boards record or action version.".into());
            }
            let rules = serde_json::from_value(input["rulesVersion"].clone())
                .map_err(|_| "Missing rules version.")?;
            let recipe = digest(&json!([input["config"], input["tree"], rules]));
            let id = input
                .get("lineage")
                .map(|s| s.as_str().ok_or("Invalid game lineage."))
                .transpose()?;
            if let (Some(a), Some(b)) = (id, &self.lineage) {
                if a != b {
                    return Err("Source lineage conflicts with the saved game.".into());
                }
            }
            // All heads of an imported tree stay together even if it lacks an ID.
            let lineage = id.or(self.lineage.as_deref()).unwrap_or(&recipe);
            if !label(lineage) {
                return Err("Invalid game lineage.".into());
            }
            let saved = Saved {
                lineage: lineage.into(),
                rules,
            };
            (recipe, Some(saved))
        } else {
            if self.lineage.is_some() {
                return Err("A lineage needs a saved game tree.".into());
            }
            (digest(&input), None)
        };
        let family = match self.family {
            Some(id) if !label(&id) || id.starts_with("recipe:") || id.starts_with("tree:") => {
                return Err("Choose a nonempty family ID without surrounding whitespace or reserved prefixes 'recipe:' and 'tree:'.".into());
            }
            Some(id) => id,
            None => match &saved {
                Some(saved) => format!("tree:{}", saved.lineage),
                None => format!("recipe:{recipe}"),
            },
        };
        Ok(Source {
            input,
            recipe,
            family,
            saved,
        })
    }
}

fn configuration(recipe: &Value) -> &Value {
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
        let contract = if self.saved.is_none() && input["kind"] == "generated" {
            generated::describe(input, request)?
        } else {
            crate::with_game(configuration(input).clone(), request)?
        };
        let entry = Description {
            recipe: self.recipe.clone(),
            family: self.family.clone(),
            lineage: self.saved.as_ref().map(|s| s.lineage.clone()),
        };
        Ok((contract, entry))
    }

    pub fn resolve(&self, source: usize, seeds: [u32; 2], branch: Option<usize>) -> Result<Setup> {
        let input = &self.input;
        let (config, head, events, generator) = if self.saved.is_some() {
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
            recipe: self.recipe.clone(),
            family: self.family.clone(),
            lineage: self.saved.as_ref().map(|s| s.lineage.clone()),
            head,
            generator,
        };
        Ok(Setup {
            config,
            origin,
            branch: events,
            rules: self.saved.as_ref().map(|s| s.rules),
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
