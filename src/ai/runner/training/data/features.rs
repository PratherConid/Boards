//! Derived tensors are cached once per game. All rows share a topology
//! and ownership labels. A missing entry can be rebuilt from verified moves.
use super::{
    super::{
        files::{self, Blob},
        runner::{
            python::{Sample, Target},
            record::Record,
            replay::{self, Decoded},
        },
        settings::PolicyTarget,
        Result,
    },
    Locator,
};
use crate::ai::{
    tensors::{Input, StaticInputs, Topology},
    Contract, Features,
};
use serde::{Deserialize, Serialize};
use std::{
    collections::{BTreeMap, HashMap},
    path::Path,
    rc::Rc,
};

#[derive(Serialize, Deserialize)]
struct Cached<T, F = Features> {
    topology: T,
    owner: Vec<i64>,
    rows: Vec<Row<F>>,
    offsets: Vec<usize>,
}

#[derive(Serialize, Deserialize)]
pub struct Row<T = Input> {
    pub input: T,
    pub target: Target,
    pub prefix: usize,
    pub phase: usize,
}

pub struct Encoded {
    pub owner: Vec<i64>,
    pub rows: Vec<Row>,
    pub offsets: Vec<usize>,
}

impl Encoded {
    pub fn sample(&self, i: usize) -> Sample<'_> {
        let row = &self.rows[i];
        Sample {
            input: &row.input,
            target: &row.target,
            owner: &self.owner,
        }
    }
}

pub fn build(r: &Record, decoded: &Decoded, policy: PolicyTarget) -> Result<Vec<u8>> {
    let sites = decoded.topology.vertices();
    let owner = r
        .ownership
        .as_ref()
        .map(|v| v.iter().map(|&x| x as i64).collect())
        .unwrap_or_else(|| vec![-1; sites]);
    let mut offsets = Vec::with_capacity(decoded.decisions.len() + 1);
    let mut rows = Vec::with_capacity(r.samples());
    for decision in &decoded.decisions {
        offsets.push(rows.len());
        for prefix in &decision.prefixes {
            let row = prefix.policy.example;
            let (actions, mut probabilities): (Vec<_>, Vec<f32>) = row
                .policy
                .iter()
                .zip(&prefix.policy.weights)
                .map(|(&(action, raw), &(kept, lcb))| {
                    (
                        action.index(),
                        match policy {
                            PolicyTarget::Raw => raw as f32,
                            PolicyTarget::Pruned => kept as f32,
                            PolicyTarget::Lcb => lcb as f32,
                        },
                    )
                })
                .unzip();
            let sum = probabilities.iter().sum::<f32>();
            if !sum.is_finite() || sum <= 0. {
                return Err("Empty policy supervision.".into());
            }
            for p in &mut probabilities {
                *p /= sum;
            }
            let target = Target {
                actions,
                probabilities,
                weight: row.weight,
                utility: decision.utility.to_vec(),
                temporal: decision.temporal.iter().flatten().copied().collect(),
            };
            rows.push(Row {
                input: &prefix.features,
                target,
                prefix: row.draft.len(),
                phase: decision.phase,
            });
        }
    }
    offsets.push(rows.len());
    Ok(rmp_serde::to_vec_named(&Cached {
        topology: decoded.topology.inputs(),
        owner,
        rows,
        offsets,
    })?)
}

fn load(
    data: &Path,
    contract: &Contract,
    loc: &Locator,
    policy: PolicyTarget,
) -> Result<(Encoded, usize)> {
    let key = loc
        .features
        .as_deref()
        .ok_or("A row has no feature file.")?;
    let path = Blob::Features.path(data, key)?;
    let bytes = if path.try_exists()? {
        files::checked(&path, key)?
    } else {
        let raw: Record = serde_json::from_slice(&Blob::Game.read(data, &loc.raw)?)?;
        let decoded = replay::decode(&raw, contract, None)?;
        let bytes = build(&raw, &decoded, policy)?;
        if files::digest(&bytes) != key {
            return Err(format!("Rebuilt features disagree with {key}").into());
        }
        Blob::Features.put(data, &bytes)?;
        bytes
    };
    let cached: Cached<StaticInputs> = rmp_serde::from_slice(&bytes)?;
    let topology = Topology::prepare(cached.topology);
    let mut memory =
        topology.bytes() + cached.owner.len() * 8 + cached.offsets.len() * size_of::<usize>();
    let rows = cached
        .rows
        .into_iter()
        .map(|row| {
            let target = row.target;
            memory += size_of::<Row>()
                + 4 * (row.input.nodes.len()
                    + row.input.context.len()
                    + target.utility.len()
                    + target.temporal.len()
                    + target.probabilities.len())
                + target.actions.len() * size_of::<usize>();
            let input = Input {
                topology: topology.clone(),
                features: row.input,
            };
            Row {
                input,
                target,
                prefix: row.prefix,
                phase: row.phase,
            }
        })
        .collect();
    Ok((
        Encoded {
            owner: cached.owner,
            rows,
            offsets: cached.offsets,
        },
        memory,
    ))
}

struct Entry {
    last: u64,
    bytes: usize,
    game: Rc<Encoded>,
}

/// Batches pin their games. The two indices give a direct lookup by digest
/// and an eviction order by last access, without scanning the entire window.
pub struct Cache<'a> {
    data: &'a Path,
    contract: &'a Contract,
    policy: PolicyTarget,
    capacity: usize,
    used: usize,
    clock: u64,
    entries: HashMap<Rc<str>, Entry>,
    order: BTreeMap<u64, Rc<str>>,
}

impl<'a> Cache<'a> {
    pub fn new(
        data: &'a Path,
        contract: &'a Contract,
        policy: PolicyTarget,
        capacity: usize,
    ) -> Self {
        Self {
            data,
            contract,
            policy,
            capacity,
            used: 0,
            clock: 0,
            entries: HashMap::new(),
            order: BTreeMap::new(),
        }
    }
    pub fn get(&mut self, loc: &Locator) -> Result<Rc<Encoded>> {
        let key = loc
            .features
            .as_deref()
            .ok_or("Missing training examples.")?;
        self.clock += 1;
        if let Some(entry) = self.entries.get_mut(key) {
            let id = self.order.remove(&entry.last).unwrap();
            entry.last = self.clock;
            self.order.insert(self.clock, id);
            return Ok(Rc::clone(&entry.game));
        }
        let (game, bytes) = load(self.data, self.contract, loc, self.policy)?;
        let game = Rc::new(game);
        if bytes <= self.capacity {
            while self.capacity - self.used < bytes {
                let (_, oldest) = self.order.pop_first().unwrap();
                self.used -= self.entries.remove(&oldest).unwrap().bytes;
            }
            self.used += bytes;
            let id: Rc<str> = key.into();
            self.order.insert(self.clock, id.clone());
            self.entries.insert(
                id,
                Entry {
                    last: self.clock,
                    bytes,
                    game: Rc::clone(&game),
                },
            );
        }
        Ok(game)
    }
}
