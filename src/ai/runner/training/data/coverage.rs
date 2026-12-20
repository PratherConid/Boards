//! Sampling weights apply to a family across all retained games. Source
//! quotas only describe the games to generate.
use super::super::{
    runner::recipes::Description,
    settings::{SampleBy, Training},
};
use super::{stats, Game, Partition, Result};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::{BTreeMap, BTreeSet};

#[derive(Serialize, Deserialize)]
pub struct Catalog {
    pub sources: Vec<Description>,
    pub alternatives: Vec<Description>,
}

impl Catalog {
    pub fn families(
        &self,
        imports: &[Game],
        weights: &BTreeMap<String, f64>,
    ) -> Result<BTreeSet<String>> {
        let mut names = BTreeMap::new();
        let declared = self
            .sources
            .iter()
            .map(|s| (&s.family, &s.recipe, s.lineage.as_ref()));
        let imported = imports
            .iter()
            .map(|g| (&g.loc.family, &g.loc.recipe, g.tree.then_some(&g.lineage)));
        for (family, recipe, lineage) in declared.chain(imported) {
            let id = (lineage.is_some(), lineage.unwrap_or(recipe));
            if names.insert(family, id).is_some_and(|old| old != id) {
                return Err(format!("Family '{family}' identifies unrelated recipes. Give them distinct family IDs.").into());
            }
        }
        for key in weights.keys() {
            if !names.contains_key(key) {
                return Err(format!("Unknown weighted family '{key}'.").into());
            }
        }
        Ok(names.into_keys().cloned().collect())
    }
}

#[derive(Serialize)]
struct Coverage<'a> {
    run: Option<&'a str>,
    source: usize,
    family: &'a str,
    recipe: &'a str,
    fresh: usize,
    train: usize,
    valid: usize,
    status: &'static str,
}

impl<'a> Coverage<'a> {
    fn new(run: Option<&'a str>, source: usize, family: &'a str, recipe: &'a str) -> Self {
        Self {
            run,
            source,
            family,
            recipe,
            fresh: 0,
            train: 0,
            valid: 0,
            status: "missing",
        }
    }
}

#[derive(Default)]
struct Members<'a> {
    fresh: Vec<&'a Game>,
    train: Vec<usize>,
    valid: Vec<&'a Game>,
}

/// An interval in the family distribution. Member indices address the
/// retained game order, including frozen offline unions.
pub struct Family {
    pub end: f64,
    pub games: Vec<usize>,
    pub decision_ends: Vec<usize>,
}

/// Compute membership and probability once for both sampling and reporting.
pub fn index(
    catalog: &Catalog,
    fresh: &[Game],
    retained: &[&Game],
    train: &Training,
    offline: bool,
) -> Result<(Value, Vec<Family>)> {
    let names = catalog.families(if offline { fresh } else { &[] }, &train.family_weights)?;
    let mut sources = BTreeMap::new();
    for (i, item) in catalog.sources.iter().enumerate() {
        if offline
            && fresh
                .iter()
                .any(|g| g.loc.family == item.family && g.loc.recipe == item.recipe)
        {
            continue;
        }
        let run = (!offline).then(|| fresh[0].key.0.as_str());
        sources.insert((run, i), Coverage::new(run, i, &item.family, &item.recipe));
    }
    let mut grouped = names
        .into_iter()
        .map(|name| (name, Members::default()))
        .collect::<BTreeMap<_, _>>();
    let window = retained.iter().enumerate().map(|(i, g)| (Some(i), *g));
    for (index, g) in fresh.iter().map(|g| (None, g)).chain(window) {
        let loc = &g.loc;
        if !offline {
            let expected = catalog.sources.get(g.source).ok_or("Unknown source.")?;
            if expected.family != loc.family
                || expected.recipe != loc.recipe
                || expected.keys != loc.keys
            {
                return Err(format!("Game {:?} disagrees with its source.", g.key).into());
            }
        }
        let run = Some(g.key.0.as_str());
        let row = sources
            .entry((run, g.source))
            .or_insert_with(|| Coverage::new(run, g.source, &loc.family, &loc.recipe));
        if row.family != loc.family || row.recipe != loc.recipe {
            return Err("A producer changed the identity of a source.".into());
        }
        let family = grouped.get_mut(&loc.family).ok_or("Unknown game family.")?;
        match (index, g.partition) {
            (None, _) => {
                row.fresh += 1;
                family.fresh.push(g);
            }
            (Some(i), Some(Partition::Train)) => {
                row.train += 1;
                family.train.push(i);
            }
            (Some(_), Some(Partition::Valid)) => {
                row.valid += 1;
                family.valid.push(g);
            }
            _ => (),
        }
    }
    let weight = |name: &str| train.family_weights.get(name).copied().unwrap_or(1.);
    let total: f64 = grouped
        .iter()
        .filter(|(_, g)| !g.train.is_empty())
        .map(|(name, _)| weight(name))
        .sum();
    if !total.is_finite() {
        return Err("The total sampling weight must be finite.".into());
    }
    let mut families = json!({});
    let mut pool = vec![];
    let mut end = 0.;
    for (name, group) in grouped {
        let weight = weight(&name);
        let members = group.train.iter().map(|&i| retained[i]).collect::<Vec<_>>();
        let probability = if members.is_empty() {
            0.
        } else {
            weight / total
        };
        families[name] = json!({
            "weight":weight, "probability":probability,
            "fresh":stats::summarize(&group.fresh), "train":stats::summarize(&members),
            "valid":stats::summarize(&group.valid)
        });
        if !members.is_empty() {
            end += probability;
            let decision_ends = if train.sample_by == SampleBy::Decision {
                members
                    .iter()
                    .scan(0, |n, g| {
                        *n += g.decisions;
                        Some(*n)
                    })
                    .collect()
            } else {
                vec![]
            };
            pool.push(Family {
                end,
                games: group.train,
                decision_ends,
            });
        }
    }
    for row in sources.values_mut() {
        row.status = if row.train > 0 {
            "trainable"
        } else if row.valid > 0 {
            "held-out"
        } else if row.fresh > 0 {
            "no retained rows"
        } else {
            "missing"
        };
        if row.train == 0 {
            println!("Source {} ({})   {}", row.source, row.family, row.status);
        }
    }
    if !catalog.alternatives.is_empty() {
        println!(
            "Alternatives declared for compatibility only   {}",
            catalog.alternatives.len()
        );
    }
    Ok((
        json!({"sources":sources.into_values().collect::<Vec<_>>(),"families":families,
        "alternatives":catalog.alternatives,"sampleBy":train.sample_by}),
        pool,
    ))
}
