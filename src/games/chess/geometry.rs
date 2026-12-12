use super::*;
use crate::graph::{Graph, Grid, Layout, Vertex, DIAGONAL, ORTHOGONAL};

pub type Dir = (i32, i32);
const HEX: [Dir; 6] = [(0, 1), (1, 0), (1, -1), (0, -1), (-1, 0), (-1, 1)];
const LEAPS: [Dir; 8] = [
    (1, 2),
    (1, -2),
    (-1, 2),
    (-1, -2),
    (2, 1),
    (2, -1),
    (-2, 1),
    (-2, -1),
];

pub struct Geometry {
    pub grid: Grid,
    pub wrap: bool,
    pub rays: Vec<(Dir, i8)>,
    pub leaps: Vec<Dir>,
    pub starts: Vec<i8>,
    hex: Option<HexCells>,
}
struct HexCells {
    cells: Vec<Dir>,
    index: [[Option<usize>; 11]; 11],
}
impl HexCells {
    fn at(&self, (q, r): Dir) -> Option<usize> {
        if q.abs().max(r.abs()) > 5 {
            return None;
        }
        self.index[(q + 5) as usize][(r + 5) as usize]
    }
}

impl Geometry {
    pub(super) fn rectangle(grid: Grid, wrap: bool) -> (Self, Graph) {
        let layout = if wrap {
            Layout::Cylinder
        } else {
            Layout::Rectangle
        };
        let board = grid
            .build(layout)
            .expect("validated chess dimensions")
            .lowercase();
        let rays = ORTHOGONAL
            .map(|d| (d, ROOK))
            .into_iter()
            .chain(DIAGONAL.map(|d| (d, BISHOP)))
            .collect();
        let mut starts = vec![0; grid.len()];
        if grid.height >= 5 {
            for i in 0..grid.width {
                starts[i + grid.width] = 1;
                starts[i + (grid.height - 2) * grid.width] = -1;
            }
        }
        (
            Self {
                grid,
                wrap,
                rays,
                leaps: LEAPS.into(),
                starts,
                hex: None,
            },
            board,
        )
    }
    pub(super) fn hexagonal() -> (Self, Graph, Board) {
        let mut hex = HexCells {
            cells: vec![],
            index: [[None; 11]; 11],
        };
        let mut vertices = vec![];
        for q in -5..=5 {
            let min = (-5).max(-q - 5);
            for r in min..=5.min(5 - q) {
                let file = b"abcdefghikl"[(q + 5) as usize] as char;
                hex.index[(q + 5) as usize][(r + 5) as usize] = Some(vertices.len());
                hex.cells.push((q, r));
                vertices.push(Vertex {
                    label: format!("{}{}", file, r - min + 1),
                    position: vec![q as f64 * 3f64.sqrt() / 2., r as f64 + q as f64 / 2.],
                });
            }
        }
        let mut edges = vec![];
        for (i, &(q, r)) in hex.cells.iter().enumerate() {
            for (x, y) in HEX {
                if let Some(j) = hex.at((q + x, r + y)).filter(|&j| j > i) {
                    edges.push([i, j])
                }
            }
        }
        let mut rays = HEX.map(|d| (d, ROOK)).to_vec();
        let mut leaps = vec![];
        for (i, (q, r)) in HEX.into_iter().enumerate() {
            let (x, y) = HEX[(i + 1) % 6];
            rays.push(((q + x, r + y), BISHOP));
            for (a, b) in [HEX[(i + 1) % 6], HEX[(i + 5) % 6]] {
                leaps.push((2 * q + a, 2 * r + b))
            }
        }
        let mut cells = vec![0; vertices.len()];
        let mut starts = cells.clone();
        for (kind, labels) in [
            (KING, "g1"),
            (QUEEN, "e1"),
            (ROOK, "c1 i1"),
            (KNIGHT, "d1 h1"),
            (BISHOP, "f1 f2 f3"),
            (PAWN, "b1 c2 d3 e4 f5 g4 h3 i2 k1"),
        ] {
            for label in labels.split_whitespace() {
                let i = vertices.iter().position(|v| v.label == label).unwrap();
                let (q, r) = hex.cells[i];
                let j = hex.at((q, -q - r)).unwrap();
                cells[i] = kind;
                cells[j] = -kind;
                if kind == PAWN {
                    starts[i] = 1;
                    starts[j] = -1
                }
            }
        }
        let geo = Self {
            grid: Grid::square(11),
            wrap: false,
            rays,
            leaps,
            starts,
            hex: Some(hex),
        };
        (
            geo,
            Graph::new(vertices, edges).unwrap(),
            Board {
                cells,
                side: 1,
                rights: 0,
                ep: None,
                half: 0,
                full: 1,
            },
        )
    }
    pub(super) fn offset(&self, i: usize, (x, y): Dir) -> Option<usize> {
        if let Some(hex) = &self.hex {
            let (a, b) = hex.cells[i];
            return hex.at((a + x, b + y));
        }
        if !self.wrap {
            return self.grid.step(i, (x, y));
        }
        let w = self.grid.width;
        self.grid.at(
            ((i % w) as i32 + x).rem_euclid(w as i32),
            (i / w) as i32 + y,
        )
    }
    pub(super) fn captures(&self, side: i8) -> [Dir; 2] {
        let d = side as i32;
        if self.hex.is_some() {
            [(d, 0), (-d, d)]
        } else {
            [(-1, d), (1, d)]
        }
    }
}
