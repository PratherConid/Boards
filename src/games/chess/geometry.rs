use crate::graph::{Graph, Grid, Layout, TileShape, Tiling, Vertex};
use crate::{game::VertexMarker, Id, Result};

/// Forward progress and the river use the original embedding, even if a
/// higher-dimensional board is projected differently in the viewer.
pub(super) fn rank(graph: &Graph, id: usize) -> f64 {
    graph.vertices[id].position.get(1).copied().unwrap_or(0.0)
}

pub(super) fn rank_bounds(graph: &Graph) -> (f64, f64) {
    (0..graph.len())
        .map(|i| rank(graph, i))
        .fold((f64::INFINITY, f64::NEG_INFINITY), |(lo, hi), y| {
            (lo.min(y), hi.max(y))
        })
}

pub(super) fn river(graph: &Graph) -> f64 {
    let (low, high) = rank_bounds(graph);
    low.midpoint(high)
}

pub(super) type Dir = (i32, i32);
// Cyclic order distinguishes adjacent directions even across a cylinder's seam.
const SQUARE: [Dir; 4] = [(0, 1), (1, 0), (0, -1), (-1, 0)];
const HEX: [Dir; 6] = [(0, 1), (1, 0), (1, -1), (0, -1), (-1, 0), (-1, 1)];

pub(crate) enum Geometry {
    Rectangle(Grid),
    Cylinder(Grid),
    Hexagon(Hexagon),
    Graph,
}

/// Records always contain a resolved layout, including dimensions.
#[derive(Clone, Copy, serde::Serialize, strum::EnumDiscriminants)]
#[strum_discriminants(name(LayoutKind), derive(serde::Deserialize))]
#[strum_discriminants(serde(rename_all = "lowercase"))]
#[serde(tag = "variant", rename_all = "lowercase")]
pub(crate) enum BoardLayout {
    Standard {},
    Chess960 {},
    Rectangular { dimensions: Grid },
    Cylinder { dimensions: Grid },
    Hexagonal { size: usize },
    Graph {},
}

#[derive(serde::Serialize)]
pub(crate) struct RecordedBoard<'a> {
    #[serde(flatten)]
    layout: BoardLayout,
    #[serde(skip_serializing_if = "Option::is_none")]
    board: Option<crate::graph::BoardDefinition<'a>>,
}

#[derive(serde::Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct BoardRequest {
    #[serde(default, deserialize_with = "crate::game::present")]
    pub variant: Option<LayoutKind>,
    #[serde(default, deserialize_with = "crate::game::present")]
    pub dimensions: Option<Grid>,
    #[serde(default, deserialize_with = "crate::game::present")]
    pub size: Option<usize>,
    pub board: Option<Graph>,
}

impl BoardRequest {
    pub fn build(self, default: BoardLayout) -> Result<(BoardLayout, Geometry, Graph)> {
        use BoardLayout::*;
        let layout = match (self.variant, self.dimensions, self.size) {
            (None, None, None) => default,
            (None, Some(dimensions), None) if matches!(default, Rectangular { .. }) => {
                Rectangular { dimensions }
            }
            (Some(LayoutKind::Standard), None, None) => Standard {},
            (Some(LayoutKind::Chess960), None, None) => Chess960 {},
            (Some(LayoutKind::Rectangular), Some(dimensions), None) => Rectangular { dimensions },
            (Some(LayoutKind::Cylinder), Some(dimensions), None) => Cylinder { dimensions },
            (Some(LayoutKind::Hexagonal), None, Some(size)) => Hexagonal { size },
            (Some(LayoutKind::Graph), None, None) => Graph {},
            _ => return Err("The board dimensions must match the selected layout.".into()),
        };
        if self.board.is_some() && !matches!(layout, Graph {}) {
            return Err("Only a graph layout takes an explicit board.".into());
        }
        let (geo, board) = match layout {
            Standard {} | Chess960 {} => Geometry::grid(Grid::square(8), false)?,
            Rectangular { dimensions } => Geometry::grid(dimensions, false)?,
            Cylinder { dimensions } => Geometry::grid(dimensions, true)?,
            Hexagonal { size } => Geometry::hexagonal(Hexagon::from_size(size)?)?,
            Graph {} => (Geometry::Graph, self.board.ok_or("Missing graph board.")?),
        };
        Ok((layout, geo, board))
    }
}

impl BoardLayout {
    pub fn record(self, graph: &Graph) -> RecordedBoard<'_> {
        RecordedBoard {
            layout: self,
            board: matches!(self, Self::Graph {}).then(|| graph.definition()),
        }
    }
}

/// Axial coordinates are kept separate from the compact vertex numbering.
pub(crate) struct Hexagon {
    cells: Vec<Dir>,
    radius: i32,
    index: Vec<Vec<Option<crate::Id>>>,
}

impl Hexagon {
    pub(super) fn len(&self) -> usize {
        self.cells.len()
    }

    fn first_rank(&self, q: i32) -> i32 {
        (-self.radius).max(-q - self.radius)
    }

    pub(super) fn radius(&self) -> i32 {
        self.radius
    }

    pub(crate) fn from_size(size: usize) -> Result<Self> {
        if size < 2 {
            return Err("A hexagon needs at least two cells per edge.".into());
        }
        let count = size
            .checked_mul(size - 1)
            .and_then(|n| n.checked_mul(3))
            .and_then(|n| n.checked_add(1))
            .ok_or("Hexagon dimensions overflow the cell count.")?;
        let mut cells = vec![];
        cells
            .try_reserve_exact(count)
            .map_err(|_| "Not enough memory for this hexagon.")?;
        let radius = (size - 1) as i32;
        let span = (radius * 2 + 1) as usize;
        let mut index = vec![vec![None; span]; span];
        for q in -radius..=radius {
            for r in (-radius).max(-q - radius)..=radius.min(radius - q) {
                index[(q + radius) as usize][(r + radius) as usize] = Some(cells.len().into());
                cells.push((q, r));
            }
        }
        Ok(Self {
            cells,
            radius,
            index,
        })
    }

    fn at(&self, (q, r): Dir) -> Option<usize> {
        self.index
            .get((q + self.radius) as usize)?
            .get((r + self.radius) as usize)
            .copied()
            .flatten()
            .map(crate::Id::index)
    }

    pub(super) fn label(&self, id: usize) -> String {
        let (q, r) = self.cells[id];
        // Gliński's file names skip j.
        let file = (q + self.radius) as usize;
        crate::graph::label(
            file + usize::from(file >= 9),
            (r - self.first_rank(q)) as usize,
        )
        .to_ascii_lowercase()
    }

    pub(super) fn promotion_cell(&self, id: usize, side: i8) -> bool {
        let (q, r) = self.cells[id];
        self.at((q, r + side as i32)).is_none()
    }

    fn graph(&self) -> Result<Graph> {
        let mut vertices = vec![];
        let mut edges = vec![];
        for (i, &(q, r)) in self.cells.iter().enumerate() {
            vertices.push(Vertex {
                label: self.label(i),
                position: vec![q as f64 * 3f64.sqrt() / 2., r as f64 + q as f64 / 2.],
            });
            for (x, y) in HEX {
                if let Some(j) = self.at((q + x, r + y)).filter(|&j| j > i) {
                    edges.push([i, j]);
                }
            }
        }
        Graph::new(vertices, edges)
    }

    pub(super) fn mirrored_pair(&self, q: i32, rank: i32) -> [usize; 2] {
        let r = self.first_rank(q) + rank - 1;
        [self.at((q, r)).unwrap(), self.at((q, -q - r)).unwrap()]
    }
}

impl Geometry {
    pub(super) fn axes(&self) -> &'static [Dir] {
        match self {
            Self::Rectangle(_) | Self::Cylinder(_) => &SQUARE,
            Self::Hexagon(_) => &HEX,
            Self::Graph => &[],
        }
    }

    pub(super) fn directions(&self) -> impl Iterator<Item = Dir> {
        let axes = self.axes();
        let diagonals = axes.iter().enumerate().map(move |(i, &(x, y))| {
            let (u, v) = axes[(i + 1) % axes.len()];
            (x + u, y + v)
        });
        axes.iter().copied().chain(diagonals)
    }

    pub(crate) fn grid(grid: Grid, cylinder: bool) -> Result<(Self, Graph)> {
        let grid = grid.check(2)?;
        if cylinder && grid.width < 3 {
            return Err("A cylinder needs at least three files.".into());
        }
        let (geo, layout) = if cylinder {
            (Self::Cylinder(grid), Layout::Cylinder)
        } else {
            (Self::Rectangle(grid), Layout::Rectangle)
        };
        let graph = grid.build(layout)?.lowercase();
        Ok(geo.tiled(graph, TileShape::Square))
    }

    pub(crate) fn wraparound_marker(&self) -> Option<VertexMarker> {
        let Self::Cylinder(grid) = self else {
            return None;
        };
        Some(VertexMarker {
            label: "Wraparound file".into(),
            color: 2,
            vertices: (0..grid.height)
                .flat_map(|rank| {
                    let first = rank * grid.width;
                    [Id::from(first), Id::from(first + grid.width - 1)]
                })
                .collect(),
        })
    }

    pub(crate) fn hexagonal(hex: Hexagon) -> Result<(Self, Graph)> {
        let graph = hex.graph()?;
        Ok(Self::Hexagon(hex).tiled(graph, TileShape::Hexagon))
    }

    fn tiled(self, mut graph: Graph, shape: TileShape) -> (Self, Graph) {
        graph.tiling = Some(Tiling {
            shape,
            shades: (0..graph.len()).map(|i| self.shade(i)).collect(),
        });
        (self, graph)
    }

    pub(super) fn shade(&self, id: usize) -> u8 {
        match self {
            Self::Graph => 0,
            Self::Rectangle(grid) | Self::Cylinder(grid) => {
                ((id % grid.width + id / grid.width) % 2) as u8
            }
            Self::Hexagon(hex) => {
                let (q, r) = hex.cells[id];
                (q - r).rem_euclid(3) as u8
            }
        }
    }

    pub(super) fn offset(&self, id: usize, (x, y): Dir) -> Option<usize> {
        match self {
            Self::Graph => None,
            Self::Rectangle(grid) => grid.step(id, (x, y)),
            Self::Cylinder(grid) => {
                let w = grid.width;
                grid.at(
                    ((id % w) as i32 + x).rem_euclid(w as i32),
                    (id / w) as i32 + y,
                )
            }
            Self::Hexagon(hex) => {
                let (q, r) = hex.cells[id];
                hex.at((q + x, r + y))
            }
        }
    }
}
