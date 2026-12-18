//! A recipe supplies a resolved configuration, provenance and an optional
//! recorded starting path. Only board generation needs access to fonts.
use crate::{generated, Result};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};

pub fn resamples_board(input: &Value) -> bool {
    input["kind"] == "generated" && input["board"]["sampling"] == "per-game"
}

pub struct Setup {
    pub config: Value,
    pub origin: Value,
    pub branch: Vec<Value>,
    pub rules: Option<usize>,
}

pub fn digest(data: &Value) -> String {
    format!("{:x}", Sha256::digest(data.to_string().as_bytes()))
}

impl Setup {
    pub fn resolve(
        input: &Value,
        source: usize,
        seeds: [u32; 2],
        branch: Option<usize>,
    ) -> Result<Self> {
        let mut setup = Self {
            config: input.clone(),
            origin: json!({"source":source}),
            branch: vec![],
            rules: None,
        };
        if input.get("tree").is_some() {
            if input["version"] != 1 || input["actionVersion"] != 1 {
                return Err("Unsupported Boards record or action version.".into());
            }
            setup.rules = Some(
                serde_json::from_value(input["rulesVersion"].clone())
                    .map_err(|_| "Missing rules version.")?,
            );
            let nodes = input["tree"]["nodes"]
                .as_array()
                .ok_or("Missing record tree.")?;
            let mut head = branch
                .or_else(|| input["head"].as_u64().map(|i| i as usize))
                .ok_or("Choose a starting node.")?;
            if head > nodes.len() {
                return Err("Unknown starting node.".into());
            }
            // All branches of one recorded tree share a validation group.
            // Keep the requested head separate from the identity of the source.
            setup.origin["recipe"] =
                digest(&json!([input["config"], input["tree"], setup.rules])).into();
            setup.origin["head"] = json!(head);
            while head != 0 {
                let node = &nodes[head - 1];
                setup.branch.push(node["event"].clone());
                head = node["parent"]
                    .as_u64()
                    .filter(|&n| n < head as u64)
                    .ok_or("Invalid record parent.")? as usize;
            }
            setup.branch.reverse();
            setup.config = input["config"].clone();
        } else {
            setup.origin["recipe"] = digest(input).into();
            if branch.is_some() {
                return Err("--branch needs a saved game tree.".into());
            } else if input["kind"] == "generated" {
                let (config, provenance) = generated::resolve(input, seeds[0], seeds[1])?;
                setup.config = config;
                setup.origin["generator"] = provenance;
            } else if let Some(config) = input.get("config") {
                setup.config = config.clone();
            }
        }
        Ok(setup)
    }
}
