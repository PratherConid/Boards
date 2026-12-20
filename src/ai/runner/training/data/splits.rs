//! A split survives replay-window eviction. Each committed snapshot links to
//! immutable additions, so a restart needs to read the chain only once.
use super::super::{files::Blob, settings::SplitBy};
use super::{Game, Partition, Result};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::{
    collections::{BTreeMap, BTreeSet},
    path::Path,
};

type Assignments = BTreeMap<String, Partition>;

#[derive(Serialize, Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct History {
    pub strategy: SplitBy,
    pub head: Option<String>,
    pub known_ancestry: bool,
}

#[derive(Serialize, Deserialize)]
struct Delta {
    parent: Option<String>,
    groups: Assignments,
}

pub struct Ledger {
    pub history: History,
    groups: Assignments,
}

impl Ledger {
    pub fn read(data: &Path, history: History) -> Result<Self> {
        let mut groups = Assignments::new();
        let mut key = history.head.clone();
        while let Some(id) = key {
            let delta: Delta = serde_json::from_slice(&Blob::Split.read(data, &id)?)?;
            for (name, partition) in delta.groups {
                if partition == Partition::Empty || groups.insert(name, partition).is_some() {
                    return Err("Invalid or reassigned split group.".into());
                }
            }
            key = delta.parent;
        }
        Ok(Self { history, groups })
    }

    pub fn len(&self) -> usize {
        self.groups.len()
    }

    pub fn initial(
        data: &Path,
        strategy: SplitBy,
        warm: Option<(&Path, &Value)>,
    ) -> Result<History> {
        let history = History {
            strategy,
            head: None,
            known_ancestry: warm.is_none(),
        };
        let mut ledger = Self::read(data, history)?;
        if let Some((path, metadata)) = warm {
            if let Some(info) = metadata.get("splitHistory") {
                let previous: History = serde_json::from_value(info.clone())?;
                let source = path.parent().ok_or("Missing checkpoint parent.")?.join(
                    metadata["data"]
                        .as_str()
                        .ok_or("Missing split history location.")?,
                );
                if previous.strategy == strategy
                    && (previous.head.is_none() || source.join("splits").is_dir())
                {
                    let prior = Self::read(&source, previous)?;
                    ledger.history.known_ancestry = prior.history.known_ancestry;
                    ledger.append(data, prior.groups)?;
                }
            }
        }
        Ok(ledger.history)
    }

    fn append(&mut self, data: &Path, groups: Assignments) -> Result<()> {
        if !groups.is_empty() {
            let delta = Delta {
                parent: self.history.head.clone(),
                groups,
            };
            self.history.head = Some(Blob::Split.put(data, &serde_json::to_vec(&delta)?)?);
            self.groups.extend(delta.groups);
        }
        Ok(())
    }

    pub fn assign(
        &mut self,
        data: &Path,
        games: &mut [Game],
        seed: u64,
        fraction: f64,
    ) -> Result<()> {
        let mut additions = Assignments::new();
        let mut pending = BTreeSet::new();
        for game in games.iter().filter(|g| g.rows > 0) {
            let key = &game.group;
            if let Some(split) = game.partition {
                let prior = self
                    .groups
                    .get(key)
                    .copied()
                    .unwrap_or_else(|| *additions.entry(key.clone()).or_insert(split));
                if split == Partition::Empty || prior != split {
                    return Err(format!("Conflicting dataset partitions for group {key}").into());
                }
            } else if !self.groups.contains_key(key) {
                pending.insert(key);
            }
        }
        let mut groups = pending
            .into_iter()
            .filter(|k| !additions.contains_key(*k))
            .map(|k| (Sha256::digest(serde_json::to_vec(&(seed, k)).unwrap()), k))
            .collect::<Vec<_>>();
        groups.sort_unstable();
        let n = groups.len();
        let valid = if n == 0 || fraction == 0. {
            0
        } else if n == 1 && (!self.groups.is_empty() || !additions.is_empty()) {
            let rank = u64::from_be_bytes(groups[0].0[..8].try_into().unwrap());
            usize::from((rank as f64) / 2f64.powi(64) < fraction)
        } else {
            ((n as f64 * fraction).round_ties_even() as usize)
                .max(1)
                .min(n - 1)
        };
        for (index, (_, key)) in groups.into_iter().enumerate() {
            additions.insert(
                key.clone(),
                if index < valid {
                    Partition::Valid
                } else {
                    Partition::Train
                },
            );
        }
        self.append(data, additions)?;
        for g in games {
            g.partition = Some(if g.rows == 0 {
                Partition::Empty
            } else {
                self.groups[&g.group]
            });
        }
        Ok(())
    }
}
