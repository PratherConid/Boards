use super::geometry::Hexagon;
use crate::graph::Grid;

/// Pawn homes are rule data and do not depend on which squares a loaded FEN occupies.
pub(super) struct Patterns {
    pub pawn_homes: Vec<i8>,
}

impl Patterns {
    pub fn graph(n: usize) -> Self {
        Self {
            pawn_homes: vec![0; n],
        }
    }

    pub fn square(grid: Grid) -> Self {
        let mut pawn_homes = vec![0; grid.len()];
        if grid.height >= 5 {
            for i in 0..grid.width {
                pawn_homes[i + grid.width] = 1;
                pawn_homes[i + (grid.height - 2) * grid.width] = -1;
            }
        }
        Self { pawn_homes }
    }

    pub fn glinski(hex: &Hexagon) -> Self {
        let mut pawn_homes = vec![0; hex.len()];
        // The pawn line follows the two lower edges one file inside the corners.
        let radius = hex.radius();
        for q in 1 - radius..radius {
            if radius < 2 || radius == 2 && q != 0 {
                continue;
            }
            let [white, black] = hex.mirrored_pair(q, radius - q.abs());
            pawn_homes[white] = 1;
            pawn_homes[black] = -1;
        }
        Self { pawn_homes }
    }
}
