//! One color's contributions to the scores of all seats. Capture rows
//! describe who made the capture, columns describe who receives the points.
use super::{GoCore, World};
use crate::Result;
use serde::{Deserialize, Serialize};

#[derive(Clone, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Scoring {
    pub territory: Vec<f64>,
    pub stones: Vec<f64>,
    pub captures: Vec<Vec<f64>>,
}

impl Scoring {
    /// Quantum Go gives each seat exactly one color with area scoring.
    pub fn area(seats: usize) -> Vec<Self> {
        (0..seats)
            .map(|color| {
                let mut weights = vec![0.; seats];
                weights[color] = 1.;
                Self {
                    territory: weights.clone(),
                    stones: weights,
                    captures: vec![vec![0.; seats]; seats],
                }
            })
            .collect()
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
