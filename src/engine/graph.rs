use crate::{Id, Result};
use serde::{Deserialize, Serialize};
use std::collections::HashSet;

pub const ORTHOGONAL: [(i32, i32); 4] = [(1, 0), (-1, 0), (0, 1), (0, -1)];
pub const DIAGONAL: [(i32, i32); 4] = [(1, 1), (1, -1), (-1, 1), (-1, -1)];
pub fn compass() -> impl Iterator<Item = (i32, i32)> {
    ORTHOGONAL.into_iter().chain(DIAGONAL)
}

#[derive(Clone, Copy, Serialize, Deserialize, Debug)]
pub struct Grid {
    pub width: usize,
    pub height: usize,
}
#[derive(Deserialize, Clone, Copy, PartialEq)]
#[serde(rename_all = "lowercase")]
pub enum Layout {
    Rectangle,
    Cylinder,
    Torus,
    Hex,
}

impl Grid {
    pub fn square(size: usize) -> Self {
        Self {
            width: size,
            height: size,
        }
    }
    pub fn read_size(value: Option<&serde_json::Value>) -> Result<Option<usize>> {
        value
            .map(|v| {
                v.as_u64()
                    .and_then(|n| usize::try_from(n).ok())
                    .filter(|&n| n > 0)
                    .ok_or_else(|| "Board width must be a positive integer.".into())
            })
            .transpose()
    }

    pub fn dimensions(value: Option<&serde_json::Value>) -> Result<Option<Self>> {
        value
            .map(|input| {
                Self::deserialize(input)
                    .map_err(|_| "Choose a whole-number board width and height.".into())
            })
            .transpose()
    }
    pub fn check(self, min_height: usize) -> Result<Self> {
        if self.width < 2 || self.height < min_height {
            return Err(format!("Choose a whole-number board width of at least 2 and height of at least {min_height}."));
        }
        Ok(self)
    }
    pub fn len(self) -> usize {
        self.width * self.height
    }
    pub fn at(self, x: i32, y: i32) -> Option<usize> {
        if x < 0 || y < 0 || x as usize >= self.width || y as usize >= self.height {
            None
        } else {
            Some(y as usize * self.width + x as usize)
        }
    }
    pub fn step(self, id: usize, (dx, dy): (i32, i32)) -> Option<usize> {
        self.at((id % self.width) as i32 + dx, (id / self.width) as i32 + dy)
    }
    pub fn graph(self) -> Result<Graph> {
        self.build(Layout::Rectangle)
    }

    pub fn build(self, layout: Layout) -> Result<Graph> {
        let Grid { width, height } = self;
        if width == 0 || height == 0 {
            return Err("Board dimensions must be positive integers.".into());
        }
        let n = width
            .checked_mul(height)
            .ok_or("Board dimensions overflow the vertex count.")?;
        let mut vertices = vec![];
        vertices
            .try_reserve_exact(n)
            .map_err(|_| "Not enough memory for this board.")?;
        let mut edges = vec![];
        for i in 0..n {
            let (x, y) = (i % width, i / width);
            let position = match layout {
                Layout::Hex => vec![x as f64 + y as f64 / 2., y as f64 * 3f64.sqrt() / 2.],
                _ => vec![x as f64, y as f64],
            };
            vertices.push(Vertex {
                label: label(x, y),
                position,
            });
            if x > 0 {
                edges.push([i - 1, i]);
            }
            if y > 0 {
                edges.push([i - width, i]);
            }
            if layout == Layout::Hex && y > 0 && x + 1 < width {
                edges.push([i - width + 1, i]);
            }
            if matches!(layout, Layout::Cylinder | Layout::Torus) && x == 0 && width > 2 {
                edges.push([i, i + width - 1]);
            }
            if layout == Layout::Torus && y == 0 && height > 2 {
                edges.push([i, i + self.len() - width]);
            }
        }
        Graph::new(vertices, edges)
    }
}

pub(crate) fn label(x: usize, y: usize) -> String {
    column_label(x, y, b"ABCDEFGHIJKLMNOPQRSTUVWXYZ")
}

pub(crate) fn column_label(mut x: usize, y: usize, files: &[u8]) -> String {
    let mut s = (y + 1).to_string();
    loop {
        s.insert(0, files[x % files.len()] as char);
        if x < files.len() {
            return s;
        }
        x = x / files.len() - 1;
    }
}

#[derive(Serialize, Deserialize, Clone)]
pub struct Vertex {
    pub label: String,
    pub position: Vec<f64>,
}
#[derive(Serialize, Clone)]
#[serde(rename_all = "lowercase")]
pub enum TileShape {
    Square,
    Hexagon,
}

#[derive(Serialize, Clone)]
pub struct Tiling {
    pub shape: TileShape,
    pub shades: Vec<u8>,
}

#[derive(Serialize)]
pub struct BoardDefinition<'a> {
    vertices: &'a [Vertex],
    edges: &'a [[Id; 2]],
}

/// A concrete graph plus the game's own rules. Adjacency is derived on load.
#[derive(Serialize)]
pub struct OnBoard<'a, Rules> {
    pub board: BoardDefinition<'a>,
    #[serde(flatten)]
    pub rules: Rules,
}

#[derive(Serialize, Clone)]
pub struct Graph {
    pub vertices: Vec<Vertex>,
    pub edges: Vec<[Id; 2]>,
    pub neighbors: Vec<Vec<Id>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub tiling: Option<Tiling>,
}
impl<'de> Deserialize<'de> for Graph {
    fn deserialize<D: serde::Deserializer<'de>>(input: D) -> std::result::Result<Self, D::Error> {
        Self::parse(serde_json::Value::deserialize(input)?).map_err(serde::de::Error::custom)
    }
}

impl Graph {
    /// Adjacency and presentation are derived again on replay.
    pub fn definition(&self) -> BoardDefinition<'_> {
        BoardDefinition {
            vertices: &self.vertices,
            edges: &self.edges,
        }
    }
    pub fn lowercase(mut self) -> Self {
        for v in &mut self.vertices {
            v.label.make_ascii_lowercase()
        }
        self
    }
    pub fn parse(mut raw: serde_json::Value) -> Result<Self> {
        let items = raw
            .get_mut("vertices")
            .and_then(serde_json::Value::as_array_mut)
            .ok_or("A board needs at least one vertex.")?;
        if items.iter().all(|v| v.get("position").is_none()) {
            let count = items.len();
            for (i, v) in items.iter_mut().enumerate() {
                if !v.is_object() {
                    return Err("Invalid vertex.".into());
                }
                let angle = i as f64 * std::f64::consts::TAU / count as f64;
                v["position"] = serde_json::json!([angle.cos(), angle.sin()]);
            }
        }
        let vertices = serde_json::from_value(raw["vertices"].take())
            .map_err(|_| "Each vertex needs a label and matching finite coordinates.")?;
        let edges: Vec<[Id; 2]> = serde_json::from_value(raw["edges"].take())
            .map_err(|_| "Each edge needs two vertex IDs.")?;
        Self::from_ids(vertices, edges)
    }
    pub fn len(&self) -> usize {
        self.vertices.len()
    }
    pub fn name(&self, i: usize) -> &str {
        &self.vertices[i].label
    }
    pub fn new(vertices: Vec<Vertex>, edges: Vec<[usize; 2]>) -> Result<Self> {
        Self::from_ids(vertices, edges.into_iter().map(|pair| pair.map(Id::from)))
    }
    pub fn adjacent(&self, offset: usize) -> impl ExactSizeIterator<Item = usize> + '_ {
        self.neighbors[offset].iter().map(|id| id.index())
    }
    fn from_ids(vertices: Vec<Vertex>, edges: impl IntoIterator<Item = [Id; 2]>) -> Result<Self> {
        let n = vertices.len();
        if n == 0 {
            return Err("A board needs at least one vertex.".into());
        }
        let mut labels = HashSet::new();
        for v in &vertices {
            if v.label.trim().is_empty()
                || v.position.is_empty()
                || v.position.len() != vertices[0].position.len()
                || v.position.iter().any(|x| !x.is_finite())
            {
                return Err("Each vertex needs a label and matching finite coordinates.".into());
            }
            if !labels.insert(v.label.to_lowercase()) {
                return Err("Board labels must be unique.".into());
            }
        }
        let mut neighbors = vec![vec![]; n];
        for [a, b] in edges {
            if a >= Id::from(n) || b >= Id::from(n) || a == b {
                return Err("Edges must join two different vertices on the board.".into());
            }
            neighbors[a.index()].push(b);
            neighbors[b.index()].push(a);
        }
        let mut edges = vec![];
        for (i, row) in neighbors.iter_mut().enumerate() {
            row.sort_unstable();
            row.dedup();
            let i = Id::from(i);
            edges.extend(row.iter().filter(|&&j| i < j).map(|&j| [i, j]));
        }
        Ok(Self {
            vertices,
            edges,
            neighbors,
            tiling: None,
        })
    }
}
