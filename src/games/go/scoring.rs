//! One color's contributions to the scores of all seats. Capture rows
//! describe who made the capture, columns describe who receives the points.
use super::{GoCore, World};
use crate::Result;
use serde::{Deserialize, Serialize};

/// Training declarations share the two branches. The generator and matcher
/// each supply their own field types. A played game stores only coefficients.
#[cfg(all(feature = "training", not(target_arch = "wasm32")))]
#[derive(Deserialize)]
#[serde(tag = "type", rename_all = "camelCase", deny_unknown_fields)]
pub(super) enum ScoringSpec<M, O, C> {
    Preset { method: M, owners: O },
    Custom { colors: C },
}

#[derive(Clone, Copy, PartialEq, Eq, Serialize, Deserialize, strum::VariantArray)]
#[serde(rename_all = "lowercase")]
#[cfg_attr(
    feature = "view-types",
    derive(ts_rs::TS),
    ts(rename = "GoScoringMethod")
)]
pub enum ScoringMethod {
    Area,
    Territory,
    Stone,
    TerritoryOnly,
    CaptureOnly,
}

impl ScoringMethod {
    /// One flag per seat, independent of who is allowed to play this color.
    pub fn color(self, owners: &[bool]) -> Scoring {
        let seats = owners.len();
        let points: Vec<_> = owners.iter().copied().map(f64::from).collect();
        let mut captures = vec![vec![0.; seats]; seats];
        if matches!(self, Self::Territory | Self::CaptureOnly) {
            for (actor, row) in captures.iter_mut().enumerate() {
                if !owners[actor] {
                    row[actor] = 1.;
                } else if seats > 1 {
                    // A captured stone owned by the actor benefits every
                    // other seat equally, including any other owners.
                    row.fill(1. / (seats - 1) as f64);
                    row[actor] = 0.;
                }
            }
        }
        Scoring {
            territory: if matches!(self, Self::Area | Self::Territory | Self::TerritoryOnly) {
                points.clone()
            } else {
                vec![0.; seats]
            },
            stones: if matches!(self, Self::Area | Self::Stone) {
                points
            } else {
                vec![0.; seats]
            },
            captures,
        }
    }

    pub fn table(self, owners: &[Vec<bool>]) -> Vec<Scoring> {
        owners.iter().map(|row| self.color(row)).collect()
    }

    /// A flag controls both a seat's points and its entire capture row.
    /// Keep that correlation when expanding alternatives for one color.
    #[cfg(all(feature = "training", not(target_arch = "wasm32")))]
    pub fn possible_colors<'a>(
        self,
        flags: impl Iterator<Item = &'a [bool]> + 'a,
    ) -> impl Iterator<Item = Scoring> + 'a {
        use itertools::Itertools;
        flags
            .map(|allowed| {
                [false, true]
                    .into_iter()
                    .filter(move |flag| allowed.contains(flag))
            })
            .multi_cartesian_product()
            .map(move |owners| self.color(&owners))
    }

    pub fn standard(self, seats: usize) -> Vec<Scoring> {
        (0..seats)
            .map(|id| {
                let mut row = vec![false; seats];
                row[id] = true;
                self.color(&row)
            })
            .collect()
    }
}

/// The editor can request a table before a game or even a board exists.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
#[cfg_attr(feature = "view-types", derive(ts_rs::TS))]
pub struct GoScoringRequest {
    method: ScoringMethod,
    seat_count: usize,
    /// Indexed by stone color, then seat.
    owners: Vec<Vec<bool>>,
}

impl GoScoringRequest {
    pub fn generate(self) -> Result<Vec<Scoring>> {
        Scoring::validate_dimensions(self.seat_count, self.owners.len())?;
        if self.owners.iter().any(|row| row.len() != self.seat_count) {
            return Err("Each stone color needs one ownership flag per seat.".into());
        }
        Ok(self.method.table(&self.owners))
    }
}

#[derive(Clone, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
#[cfg_attr(feature = "view-types", derive(ts_rs::TS), ts(rename = "ColorScoring"))]
pub struct Scoring {
    pub territory: Vec<f64>,
    pub stones: Vec<f64>,
    /// Rows select the capturing seat. Columns select the seat receiving points.
    pub captures: Vec<Vec<f64>>,
}

impl Scoring {
    /// Quantum Go gives each seat exactly one color with area scoring.
    pub fn area(seats: usize) -> Vec<Self> {
        ScoringMethod::Area.standard(seats)
    }

    pub fn validate_dimensions(seats: usize, colors: usize) -> Result<()> {
        if seats == 0 {
            return Err("Go seat count must be a positive integer.".into());
        }
        if colors == 0 {
            return Err("Go needs at least one stone color.".into());
        }
        // Capture coefficients require a seat-by-seat matrix per color.
        if seats > 1_000_000 / seats / colors {
            return Err("Too many seat and stone combinations.".into());
        }
        Ok(())
    }

    pub fn validate(&self, seats: usize) -> Result<()> {
        let mut rows = [&self.territory, &self.stones]
            .into_iter()
            .chain(&self.captures);
        if self.captures.len() != seats
            || rows.any(|row| row.len() != seats || row.iter().any(|x| !x.is_finite()))
        {
            return Err("Each color needs a finite territory and stone weight per seat and a square capture matrix indexed by seat.".into());
        }
        Ok(())
    }

    // Tactical heuristics associate chains with seats that benefit from
    // their presence. Credits for removing the chain are separate.
    pub fn benefits(&self, seat: usize) -> bool {
        self.stones[seat] > 0. || self.territory[seat] > 0.
    }

    pub fn has_beneficiary(&self) -> bool {
        (0..self.stones.len()).any(|seat| self.benefits(seat))
    }
}

impl GoCore {
    /// Exact scores and heuristic estimates use the same linear map.
    /// Each entry supplies (stones, territory) for one color in palette order.
    pub(super) fn seat_scores(
        &self,
        world: &World,
        counts: impl IntoIterator<Item = (f64, f64)>,
    ) -> Vec<f64> {
        let mut scores = self.rules.komi.clone();
        for ((weights, removed), (stones, territory)) in
            self.rules.scoring.iter().zip(&world.captures).zip(counts)
        {
            for (seat, score) in scores.iter_mut().enumerate() {
                *score += stones * weights.stones[seat] + territory * weights.territory[seat];
            }
            for (&count, row) in removed.iter().zip(&weights.captures) {
                if count != 0 {
                    for (score, weight) in scores.iter_mut().zip(row) {
                        *score += count as f64 * weight;
                    }
                }
            }
        }
        scores
    }
}
