use crate::Result;
use serde::{Deserialize, Serialize};
use std::collections::HashSet;

pub const MAX_VERTICES: usize = 16384;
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
    pub fn check(self, min_height: usize) -> Result<Self> {
        if self.width < 2 || self.height < min_height {
            return Err(format!("Choose a whole-number board width of at least 2 and height of at least {min_height}."));
        }
        if self.width.saturating_mul(self.height) > MAX_VERTICES {
            return Err("Choose a board with at most 16,384 squares.".into());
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
    pub fn graph(self) -> Graph {
        self.build(Layout::Rectangle).expect("validated grid")
    }

    pub fn build(self, layout: Layout) -> Result<Graph> {
        let Grid { width, height } = self;
        if width == 0 || height == 0 || width.saturating_mul(height) > MAX_VERTICES {
            return Err("This board needs positive dimensions and at most 16,384 vertices.".into());
        }
        let mut vertices = Vec::with_capacity(self.len());
        let mut edges = vec![];
        for i in 0..self.len() {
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

pub(crate) fn label(mut x: usize, y: usize) -> String {
    let mut s = (y + 1).to_string();
    loop {
        s.insert(0, (b'A' + (x % 26) as u8) as char);
        if x < 26 {
            return s;
        }
        x = x / 26 - 1;
    }
}

#[derive(Serialize, Deserialize, Clone)]
pub struct Vertex {
    pub label: String,
    pub position: Vec<f64>,
}
#[derive(Serialize)]
#[serde(rename_all = "lowercase")]
pub enum TileShape {
    Square,
    Hexagon,
}

#[derive(Serialize)]
pub struct Tiling {
    pub shape: TileShape,
    pub shades: Vec<u8>,
}

#[derive(Serialize)]
pub struct Graph {
    pub vertices: Vec<Vertex>,
    pub edges: Vec<[usize; 2]>,
    pub neighbors: Vec<Vec<usize>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub tiling: Option<Tiling>,
}
impl Graph {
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
        let edges = serde_json::from_value(raw["edges"].take())
            .map_err(|_| "Each edge needs two vertex IDs.")?;
        Self::new(vertices, edges)
    }
    pub fn len(&self) -> usize {
        self.vertices.len()
    }
    pub fn name(&self, i: usize) -> &str {
        &self.vertices[i].label
    }
    pub fn new(vertices: Vec<Vertex>, edges: Vec<[usize; 2]>) -> Result<Self> {
        let n = vertices.len();
        if n == 0 {
            return Err("A board needs at least one vertex.".into());
        }
        if n > MAX_VERTICES {
            return Err("A board can have at most 16,384 vertices.".into());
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
            if a >= n || b >= n || a == b {
                return Err("Edges must join two different vertices on the board.".into());
            }
            neighbors[a].push(b);
            neighbors[b].push(a);
        }
        let mut edges = vec![];
        for (i, row) in neighbors.iter_mut().enumerate() {
            row.sort_unstable();
            row.dedup();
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
