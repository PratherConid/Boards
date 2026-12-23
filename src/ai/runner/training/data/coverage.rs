//! Diagnostics identify sources by producer and index. Imported runs may
//! assign the same index to entirely different generators.
use super::{Game, Partition, Result};
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;

#[derive(Serialize, Deserialize)]
pub struct Coverage {
    pub sources: Vec<Counts>,
}

#[derive(Serialize, Deserialize, Default)]
pub struct Counts {
    pub run: String,
    pub source: usize,
    pub fresh: usize,
    pub train: usize,
    pub valid: usize,
}

impl Counts {
    pub fn status(&self) -> &'static str {
        if self.train > 0 {
            "trainable"
        } else if self.valid > 0 {
            "held-out"
        } else if self.fresh > 0 {
            "no retained rows"
        } else {
            "missing"
        }
    }
}

pub fn report(
    producer: Option<(&str, usize)>,
    fresh: &[Game],
    retained: &[&Game],
) -> Result<Coverage> {
    let mut sources = BTreeMap::new();
    if let Some((run, count)) = producer {
        for source in 0..count {
            sources.insert((run, source), Counts::default());
        }
    }
    for (fresh, game) in fresh
        .iter()
        .map(|g| (true, g))
        .chain(retained.iter().map(|&g| (false, g)))
    {
        let key = (game.key.0.as_str(), game.source);
        if producer.is_some() && !sources.contains_key(&key) {
            return Err(format!("Unknown source for game {:?}.", game.key).into());
        }
        let counts = sources.entry(key).or_default();
        if fresh {
            counts.fresh += 1;
        } else {
            match game.partition {
                Some(Partition::Train) => counts.train += 1,
                Some(Partition::Valid) => counts.valid += 1,
                _ => (),
            }
        }
    }
    Ok(Coverage {
        sources: sources
            .into_iter()
            .map(|((run, source), counts)| Counts {
                run: run.into(),
                source,
                ..counts
            })
            .collect(),
    })
}
