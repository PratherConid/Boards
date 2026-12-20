//! Sampling weights apply to a family across all retained games. Source
//! quotas only describe the games to generate.
use super::super::{runner::recipes::Description, settings::Training};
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

pub fn report(
    catalog: &Catalog,
    fresh: &[Game],
    retained: &[&Game],
    train: &Training,
    offline: bool,
) -> Result<(Value, BTreeMap<String, f64>)> {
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
    let mut grouped = BTreeMap::<(&str, &str), Vec<&Game>>::new();
    for (is_fresh, g) in fresh
        .iter()
        .map(|g| (true, g))
        .chain(retained.iter().map(|g| (false, *g)))
    {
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
        let name = match (is_fresh, g.partition) {
            (true, _) => {
                row.fresh += 1;
                "fresh"
            }
            (_, Some(Partition::Train)) => {
                row.train += 1;
                "train"
            }
            (_, Some(Partition::Valid)) => {
                row.valid += 1;
                "valid"
            }
            _ => continue,
        };
        grouped.entry((&loc.family, name)).or_default().push(g);
    }
    let mut families = json!({});
    let mut probabilities = BTreeMap::new();
    for name in names {
        let weight = train.family_weights.get(&name).copied().unwrap_or(1.);
        let mut entry = json!({"weight":weight,"probability":0.});
        if grouped.contains_key(&(name.as_str(), "train")) {
            probabilities.insert(name.clone(), weight);
        }
        for split in ["fresh", "train", "valid"] {
            let games = grouped
                .get(&(name.as_str(), split))
                .map(Vec::as_slice)
                .unwrap_or_default();
            entry[split] = stats::summarize(games);
        }
        families[name] = entry;
    }
    let total = probabilities.values().sum::<f64>();
    if !total.is_finite() {
        return Err("The total sampling weight must be finite.".into());
    }
    for (key, v) in &mut probabilities {
        *v /= total;
        families[key]["probability"] = json!(*v);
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
        probabilities,
    ))
}
