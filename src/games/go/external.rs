//! Facts shared by Go interchange and external opponents. Compute them once
//! from the resolved game, never from a preset, model name or vertex label.
mod grid;

use super::{config::Ko, scoring::Scoring, Go};
use crate::{game::Game, Result};
pub use grid::GoGrid;
use serde::Serialize;
use strum::VariantArray;

#[derive(Serialize)]
#[cfg_attr(feature = "view-types", derive(ts_rs::TS))]
pub struct GoMetadata {
    pub standard: Result<StandardGo>,
}

#[derive(Serialize)]
#[cfg_attr(feature = "view-types", derive(ts_rs::TS))]
pub struct StandardGo {
    pub ko: Ko,
    pub suicide: bool,
    pub scoring: ExternalScoring,
    pub komi: f64,
    pub first: &'static str,
    // SGF uses the drawing's orientation. Engine coordinates depend only
    // on adjacency and require a legal setup even for a saved position.
    pub grid: Result<GoGrid>,
}

#[derive(Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Serialize, VariantArray)]
#[serde(rename_all = "lowercase")]
#[cfg_attr(feature = "view-types", derive(ts_rs::TS))]
pub enum ExternalScoring {
    Area,
    Territory,
    Stone,
    TerritoryOnly,
}

impl ExternalScoring {
    pub fn profiles() -> impl Iterator<Item = (Self, Vec<Scoring>)> {
        Self::VARIANTS.iter().copied().map(|name| {
            let mut weights = Scoring::area(2);
            for (color, w) in weights.iter_mut().enumerate() {
                if name == Self::Stone {
                    w.territory.fill(0.);
                }
                if matches!(name, Self::Territory | Self::TerritoryOnly) {
                    w.stones.fill(0.);
                }
                if name == Self::Territory {
                    // A prisoner counts for the opposite color even on suicide.
                    for row in &mut w.captures {
                        row[1 - color] = 1.;
                    }
                }
            }
            (name, weights)
        })
    }
}

pub(super) const COLORS: [&str; 2] = ["B", "W"];

/// The GTP kata-set-rules extension and JSON analysis accept the same rules.
/// Boards can represent ordinary area scoring without suicide exactly.
#[cfg(any(feature = "training", feature = "view-types"))]
pub(super) fn kata_area_rules(ko: Ko) -> serde_json::Value {
    let ko = match ko {
        Ko::Simple => "SIMPLE",
        Ko::Positional => "POSITIONAL",
        Ko::Situational => "SITUATIONAL",
    };
    serde_json::json!({
        "ko": ko, "scoring": "AREA", "suicide": false, "tax": "NONE",
        "hasButton": false, "friendlyPassOk": false, "whiteHandicapBonus": "0"
    })
}

#[cfg(feature = "view-types")]
pub(crate) fn protocol_profiles() -> serde_json::Value {
    use std::collections::BTreeMap;
    let rules = Ko::VARIANTS.iter().map(|&ko| (ko, kata_area_rules(ko)));
    serde_json::json!({
        "colors": COLORS,
        "scoring": ExternalScoring::profiles().collect::<BTreeMap<_, _>>(),
        "kataArea": rules.collect::<BTreeMap<_, _>>(),
    })
}

impl Go {
    pub(super) fn standard(&self) -> Result<StandardGo> {
        let r = self.rules();
        if r.counts.seats != 2 || r.counts.colors != 2 {
            return Err("Expected two players, each owning one stone color.".into());
        }
        if r.turns.len() != 2
            || r.turns[0].player == r.turns[1].player
            || r.turns.iter().any(|t| {
                t.stones != [t.player.value() + 1]
                    || !t.protected.is_empty()
                    || !t.friendly.is_empty()
            })
        {
            return Err("Expected alternating turns with ordinary captures.".into());
        }
        if r.forced_pass_only
            || r.max_plies.is_some()
            || r.global_limits
                .iter()
                .chain(r.player_limits.iter().flatten())
                .any(Option::is_some)
        {
            return Err("Expected voluntary passes and no placement or ply limits.".into());
        }
        let scoring = ExternalScoring::profiles()
            .find_map(|(name, weights)| (weights == r.scoring).then_some(name))
            .ok_or("Cannot represent these scoring weights.")?;
        Ok(StandardGo {
            ko: r.ko_rule,
            suicide: r.allow_suicide,
            scoring,
            komi: r.komi[1] - r.komi[0],
            first: COLORS[r.turns[0].player.index()],
            grid: GoGrid::new(&self.info().board, &r.setup),
        })
    }
}
