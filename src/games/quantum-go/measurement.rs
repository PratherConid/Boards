use super::State;
use crate::{game::Chance, graph::Graph, Result};
use serde_json::{json, Value};

#[derive(Clone)]
pub enum Measurement {
    Capture(Vec<Vec<usize>>),
    Limit,
    Pass,
    End,
}
#[derive(Clone)]
pub struct Observation {
    sites: Vec<usize>,
    captures: usize,
    consistent: usize,
    total: usize,
}

fn capture_id(sites: &[usize]) -> String {
    format!(
        "captures:{}",
        sites
            .iter()
            .map(usize::to_string)
            .collect::<Vec<_>>()
            .join(",")
    )
}
impl Observation {
    pub fn report(&self, v: &mut Value, board: &Graph) {
        let percent = |n: usize| {
            let tenths = (n * 1000 + self.total / 2) / self.total;
            format!("{}%", tenths as f64 / 10.)
        };
        let label = if self.sites.is_empty() {
            "No stones captured".into()
        } else {
            format!(
                "Captured {}",
                self.sites
                    .iter()
                    .map(|&i| board.name(i))
                    .collect::<Vec<_>>()
                    .join(", ")
            )
        };
        v["details"] = json!([
            label,
            format!(
                "Before measurement · Any capture {} · Observed outcome {}",
                percent(self.captures),
                percent(self.consistent)
            )
        ]);
        v["highlighted"] = json!(self.sites);
    }
}
impl Measurement {
    pub fn outcomes(&self, total: usize) -> Vec<Chance> {
        let label = match self {
            Self::End => "Board determined for scoring",
            Self::Pass => "Board determined after passes",
            Self::Limit => "Board determined at reality limit",
            Self::Capture(groups) => {
                let mut options: Vec<Chance> = vec![];
                for sites in groups {
                    let id = capture_id(sites);
                    if let Some(entry) = options.iter_mut().find(|c| c.id == id) {
                        entry.weight += 1
                    } else {
                        let label = if sites.is_empty() {
                            "Measurement · no capture".into()
                        } else {
                            format!("Measurement · {} captured", sites.len())
                        };
                        options.push(Chance {
                            id,
                            label,
                            weight: 1,
                        });
                    }
                }
                return options;
            }
        };
        (0..total)
            .map(|i| Chance {
                id: format!("world:{i}"),
                label: label.into(),
                weight: 1,
            })
            .collect()
    }
    pub fn resolve(&self, s: &mut State, id: &str) -> Result<()> {
        let invalid = "Invalid measurement outcome.";
        if let Self::Capture(groups) = self {
            let sites = groups
                .iter()
                .find(|g| capture_id(g) == id)
                .ok_or(invalid)?
                .clone();
            let mut groups_iter = groups.iter();
            s.worlds.retain(|_| groups_iter.next() == Some(&sites));
            s.observed = Some(Observation {
                sites,
                captures: groups.iter().filter(|g| !g.is_empty()).count(),
                consistent: s.worlds.len(),
                total: groups.len(),
            });
        } else {
            let i: usize = id
                .strip_prefix("world:")
                .and_then(|s| s.parse().ok())
                .ok_or(invalid)?;
            s.worlds = vec![s.worlds.get(i).ok_or(invalid)?.clone()];
        }
        Ok(())
    }
}
