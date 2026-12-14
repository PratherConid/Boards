//! Ordered embedded graphs used while evaluating Cleg. Sparse adjacency keeps
//! large lattices inexpensive and gives every traversal a stable order.
use super::*;
use crate::graph::{Graph, Grid, Layout};
use std::collections::BTreeSet;

mod fractals;
mod grids;
mod lattices;
mod polytopes;
mod simplex;

#[derive(Clone, Default)]
pub struct Board {
    pub pos: Vec<Vec<f64>>,
    pub adj: Vec<BTreeSet<usize>>,
}
impl From<Graph> for Board {
    fn from(graph: Graph) -> Self {
        Self {
            pos: graph.vertices.into_iter().map(|v| v.position).collect(),
            adj: graph
                .neighbors
                .into_iter()
                .map(|row| row.into_iter().map(crate::Id::index).collect())
                .collect(),
        }
    }
}
impl Board {
    pub fn new(pos: Vec<Vec<f64>>) -> Result<Self> {
        let n = pos.len();
        if n.saturating_mul(pos.first().map_or(0, Vec::len)) > limits::MAX_WORK {
            return Err("Cleg exceeded its evaluation budget.".into());
        }
        Ok(Self {
            pos,
            adj: vec![BTreeSet::new(); n],
        })
    }
    pub fn len(&self) -> usize {
        self.pos.len()
    }
    pub fn dim(&self) -> usize {
        self.pos.first().map_or(0, Vec::len)
    }
    pub fn push(&mut self, p: Vec<f64>) -> Result<usize> {
        let id = self.len();
        if (id + 1).saturating_mul(p.len()) > limits::MAX_WORK {
            return Err("Cleg exceeded its evaluation budget.".into());
        }
        self.pos.push(p);
        self.adj.push(BTreeSet::new());
        Ok(id)
    }
    pub fn link(&mut self, i: usize, j: usize) {
        if i != j {
            self.adj[i].insert(j);
            self.adj[j].insert(i);
        }
    }
    pub fn edges(&self) -> impl Iterator<Item = [usize; 2]> + '_ {
        self.adj
            .iter()
            .enumerate()
            .flat_map(|(i, row)| row.range(i + 1..).map(move |&j| [i, j]))
    }
    pub fn scale(&mut self, f: f64) {
        for x in self.pos.iter_mut().flatten() {
            *x *= f
        }
    }
    pub fn center(&self, ids: &[usize]) -> Vec<f64> {
        let mut p = vec![0.; self.dim()];
        for &i in ids {
            for (x, y) in p.iter_mut().zip(&self.pos[i]) {
                *x += y
            }
        }
        for x in &mut p {
            *x /= ids.len() as f64
        }
        p
    }
    pub fn induce(
        &self,
        keep: impl Fn(usize) -> bool,
        edges: impl IntoIterator<Item = [usize; 2]>,
    ) -> Result<Self> {
        let mut out = Self::default();
        let mut map = vec![None; self.len()];
        for (i, slot) in map.iter_mut().enumerate() {
            if keep(i) {
                *slot = Some(out.push(self.pos[i].clone())?)
            }
        }
        for [a, b] in edges {
            if let (Some(&Some(i)), Some(&Some(j))) = (map.get(a), map.get(b)) {
                out.link(i, j)
            }
        }
        Ok(out)
    }
    pub fn quotient(&self, pairs: impl IntoIterator<Item = [usize; 2]>) -> Result<Self> {
        let mut parent: Vec<_> = (0..self.len()).collect();
        fn root(p: &mut [usize], mut i: usize) -> usize {
            while p[i] != i {
                p[i] = p[p[i]];
                i = p[i]
            }
            i
        }
        for [i, j] in pairs {
            let a = root(&mut parent, i);
            let b = root(&mut parent, j);
            parent[a] = b;
        }
        let mut groups: Vec<Vec<usize>> = vec![];
        let mut classes = HashMap::new();
        let mut map = vec![];
        for i in 0..self.len() {
            let group = *classes.entry(root(&mut parent, i)).or_insert_with(|| {
                groups.push(vec![]);
                groups.len() - 1
            });
            groups[group].push(i);
            map.push(group)
        }
        let mut out = Self::new(groups.iter().map(|g| self.center(g)).collect())?;
        for [i, j] in self.edges() {
            out.link(map[i], map[j])
        }
        Ok(out)
    }
}
pub fn distance2(a: &[f64], b: &[f64]) -> f64 {
    a.iter().zip(b).map(|(x, y)| (x - y) * (x - y)).sum()
}

pub fn construct(ev: &mut Evaluator, name: &str, args: &[Value]) -> Result<Board> {
    if name == "subHcublatB" {
        return grids::sub_lattice(ev, args);
    }
    let cx = &mut ev.cx;
    if name == "hcubB" {
        return grids::cuboid(
            cx,
            args[0].int()?,
            &args[1]
                .list()
                .iter()
                .map(Value::int)
                .collect::<Result<Vec<_>>>()?,
        );
    }
    let ns = args
        .iter()
        .take_while(|v| matches!(v, Value::Num(_)))
        .map(Value::int)
        .collect::<Result<Vec<_>>>()?;
    let b = match name {
        "rectB" | "lineB" | "cublatB" => return grids::cuboid(cx, ns.len(), &ns),
        "rectdB" => grids::diagonal(cx, ns[0], ns[1], ns[2])?,
        "torusB" | "hexGridB" => {
            cx.lattice(&ns)?;
            Grid {
                width: ns[0],
                height: ns[1],
            }
            .build(if name == "torusB" {
                Layout::Torus
            } else {
                Layout::Hex
            })?
            .into()
        }
        "trihexB" | "hexB" | "hexdelB" => lattices::hex(cx, name, ns[0])?,
        "twsqB" | "gtsqB" | "snubsqB" => {
            lattices::squares(cx, name, ns[0], ns[1], *ns.get(2).unwrap_or(&2))?
        }
        "triB" => lattices::triangle(cx, ns[0])?,
        "simplexB" => simplex::mesh(cx, ns[0], ns[1], ns[2], false)?,
        "tetraB" => simplex::mesh(cx, 3, 3, 2, false)?,
        "diamondCubicB" => simplex::mesh(cx, 3, 3, ns[0], true)?,
        "sierB" => simplex::sierpinski(cx, ns[0], ns[1])?,
        "regpolyB" | "apB" | "starB" => polytopes::polygon(cx, name, ns[0])?,
        "orthoB" => polytopes::orthoplex(cx, ns[0])?,
        "octaB" => polytopes::orthoplex(cx, 3)?,
        "reg24CellB" | "reg120CellB" | "reg600CellB" => polytopes::cell(name)?,
        "mengerB" => fractals::menger(cx, ns[0], ns[1], args[2].text())?,
        _ => fractals::flake(cx, name, &ns)?,
    };
    Ok(b)
}
pub fn from_bitmap(cx: &mut Context, bitmap: Vec<Vec<bool>>) -> Result<Board> {
    let h = bitmap.len();
    let w = bitmap.first().map_or(0, Vec::len);
    let b = grids::cuboid(cx, 2, &[w, h])?;
    let out = b.induce(|i| bitmap[h - 1 - i / w][i % w], b.edges())?;
    Ok(out)
}
