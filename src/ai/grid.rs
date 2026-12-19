//! Map the saved floating-point embedding to a model's fixed spatial lattice.
//! Coordinates and graph IDs in the game itself are never modified.
mod raster;
#[cfg(test)]
mod tests;

use crate::{graph::Graph, Result};
use serde::{Deserialize, Serialize};
use std::{
    collections::HashMap,
    hash::{Hash, Hasher},
};

#[derive(Clone, Debug, PartialEq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct GridSpec {
    side_lens: Vec<usize>,
    embed_scale: f64,
    conn_px: usize,
}

// Check the size before allocating. A model file or server advertisement can
// specify a huge, almost empty grid even for a single-vertex game.
const MAX_GEOMETRY_BYTES: usize = 256 << 20;

#[derive(Clone, Copy)]
pub struct Shape {
    pub cells: usize,
    pub channels: usize,
}

impl GridSpec {
    pub fn shape(&self) -> Result<Shape> {
        let d = self.side_lens.len();
        if !matches!(d, 2 | 3) || self.side_lens.contains(&0) {
            return Err("A CNN needs two or three positive grid side lengths.".into());
        }
        if !self.embed_scale.is_finite() || self.embed_scale <= 0. {
            return Err("Expected a finite positive embedScale.".into());
        }
        let overflow = "CNN grid size overflow.";
        let cells = self
            .side_lens
            .iter()
            .copied()
            .try_fold(1usize, usize::checked_mul)
            .ok_or(overflow)?;
        let channels = self
            .conn_px
            .checked_pow(d as u32)
            .and_then(|n| n.checked_add(1))
            .ok_or(overflow)?;
        if cells > MAX_GEOMETRY_BYTES / 4 / channels {
            return Err(
                "CNN geometry exceeds 256 MiB per board. Reduce sideLens or connPx.".into(),
            );
        }
        Ok(Shape { cells, channels })
    }

    fn slots(&self, positions: &[&[f64]]) -> Result<Vec<i64>> {
        self.shape()?;
        let points = quantize(positions, self.side_lens.len(), self.embed_scale)?;
        let mut slots = Vec::with_capacity(points.len());
        for (i, p) in points.iter().enumerate() {
            let mut slot = 0;
            for (axis, &side) in self.side_lens.iter().enumerate().rev() {
                if p[axis] >= side {
                    let required: Vec<_> = (0..self.side_lens.len())
                        .map(|d| points.iter().map(|q| q[d] + 1).max().unwrap())
                        .collect();
                    return Err(format!(
                        "Vertex {i} exceeds CNN sideLens {:?} on axis {axis} at embedScale {}. Minimum sideLens for this draw: {required:?}.",
                        self.side_lens, self.embed_scale
                    ));
                }
                slot = slot * side + p[axis];
            }
            slots.push(slot as i64);
        }
        Ok(slots)
    }

    #[cfg(all(feature = "training", not(target_arch = "wasm32")))]
    pub fn check(&self, board: &Graph) -> Result<()> {
        self.slots(&positions(board)).map(drop)
    }

    /// Componentwise maxima over the boards seen so far. This is a sizing
    /// aid. A subsequent draw must still pass the same fit checks.
    #[cfg(all(feature = "training", not(target_arch = "wasm32")))]
    pub fn covering(previous: Option<Self>, board: &Graph, scale: f64) -> Result<Self> {
        let mut grid = previous.unwrap_or_else(|| Self {
            side_lens: vec![1; board.vertices[0].position.len()],
            embed_scale: scale,
            conn_px: 0,
        });
        grid.shape()?;
        for p in quantize(&positions(board), grid.side_lens.len(), grid.embed_scale)? {
            for (side, coord) in grid.side_lens.iter_mut().zip(p) {
                *side = (*side).max(coord + 1);
            }
        }
        grid.shape()?;
        Ok(grid)
    }

    pub fn prepare(&self, board: &Graph) -> Result<GridInput> {
        let Shape { cells, channels } = self.shape()?;
        let slots = self.slots(&positions(board))?;
        let mut geometry = vec![0.; cells * channels];
        for &s in &slots {
            geometry[s as usize * channels] = 1.;
        }
        if self.conn_px > 0 {
            raster::draw(self, board, &slots, channels, &mut geometry);
        }
        Ok(GridInput {
            slots,
            geometry,
            cells,
        })
    }
}

fn positions(board: &Graph) -> Vec<&[f64]> {
    board
        .vertices
        .iter()
        .map(|v| v.position.as_slice())
        .collect()
}

// A fit check must scale with vertex count even when the box has many holes.
fn quantize(positions: &[&[f64]], dim: usize, scale: f64) -> Result<Vec<[usize; 3]>> {
    let mut min = [f64::INFINITY; 3];
    for &p in positions {
        if p.len() != dim {
            return Err(format!(
                "This CNN needs a {dim}D embedding. The board has {} dimensions.",
                p.len()
            ));
        }
        for (lo, &x) in min.iter_mut().zip(p) {
            *lo = lo.min(x);
        }
    }
    let mut occupied = HashMap::with_capacity(positions.len());
    let mut points = Vec::with_capacity(positions.len());
    for (i, &p) in positions.iter().enumerate() {
        let mut point = [0; 3];
        for axis in 0..dim {
            let x = ((p[axis] - min[axis]) * scale + 0.5).floor();
            if !x.is_finite() || x >= usize::MAX as f64 {
                return Err(format!(
                    "CNN coordinate overflow at vertex {i}, axis {axis}."
                ));
            }
            point[axis] = x as usize;
        }
        if let Some(j) = occupied.insert(point, i) {
            let why = if positions[j] == p {
                "These vertices have identical coordinates."
            } else {
                "Try a larger embedScale and matching sideLens."
            };
            return Err(format!(
                "Vertices {j} and {i} share CNN cell {:?} at embedScale {scale}. {why}",
                &point[..dim]
            ));
        }
        points.push(point);
    }
    Ok(points)
}

/// Geometry is [cells, 1 + connPx^dimension]. Channel zero marks real vertices.
#[derive(Debug, PartialEq, Serialize)]
pub struct GridInput {
    pub slots: Vec<i64>,
    pub geometry: Vec<f32>,
    pub cells: usize,
}

// Pixels are finite and deterministic. Hash only the sparse slots, then
// compare the complete image on a hit (same embedding, different edges).
impl Eq for GridInput {}
impl Hash for GridInput {
    fn hash<H: Hasher>(&self, state: &mut H) {
        self.slots.hash(state);
    }
}

pub fn check_embedding(grid: &str, positions: &str) -> Result<()> {
    let spec: GridSpec =
        serde_json::from_str(grid).map_err(|e| format!("Invalid CNN grid: {e}"))?;
    let points: Vec<Vec<f64>> =
        serde_json::from_str(positions).map_err(|e| format!("Invalid board positions: {e}"))?;
    spec.slots(&points.iter().map(Vec::as_slice).collect::<Vec<_>>())
        .map(drop)
}
