//! Cartesian products. A restricted factor is evaluated before expansion so
//! even a product whose unrestricted size is too large can have a small result.
use super::*;
use selectors::argument;
use std::collections::BTreeSet;
type Tuple = Vec<usize>;

pub struct Filter {
    depth: usize,
    op: Op,
}
enum Op {
    All,
    Base(usize, Rc<Selector>, Option<Rc<Selector>>),
    Union(Vec<Rc<Filter>>),
    Inter(Vec<Rc<Filter>>),
    Diff(Rc<Filter>, Rc<Filter>),
}
fn filter(v: &Value) -> Rc<Filter> {
    let Value::Product(p) = v else { unreachable!() };
    p.clone()
}

pub fn call(cx: &mut Context, name: &str, args: &[Value]) -> Result<Value> {
    let mut depth = 1;
    let op = match name {
        "psAll" => Op::All,
        "psBase" => Op::Base(args[0].int()?, argument(&args[1], None)?, None),
        "psBaseNE" => Op::Base(
            args[0].int()?,
            argument(&args[1], Some(Kind::Node))?,
            Some(argument(&args[2], Some(Kind::Edge))?),
        ),
        "psUnion" | "psInter" => {
            let parts: Vec<_> = args[0].list().iter().map(filter).collect();
            depth += parts.iter().map(|p| p.depth).max().unwrap_or(0);
            if name == "psUnion" {
                Op::Union(parts)
            } else {
                Op::Inter(parts)
            }
        }
        "psDiff" => {
            let (a, b) = (filter(&args[0]), filter(&args[1]));
            depth += a.depth.max(b.depth);
            Op::Diff(a, b)
        }
        "multiProd" | "prod" => {
            let (factors, op) = if name == "prod" {
                (args, &Op::All)
            } else {
                let Value::Product(p) = &args[1] else {
                    unreachable!()
                };
                (args[0].list(), &p.op)
            };
            if factors.is_empty() {
                return Err("multiProd needs at least one board.".into());
            }
            let boards: Vec<_> = factors.iter().map(Value::graph).collect();
            let selection = op.evaluate(cx, &boards)?;
            limits::check_size(selection.nodes.len())?;
            let mut b = Board::default();
            let mut ids = HashMap::new();
            for tuple in selection.nodes {
                let p = boards
                    .iter()
                    .zip(&tuple)
                    .flat_map(|(board, &i)| board.pos[i].iter().copied())
                    .collect();
                ids.insert(tuple, b.push(p)?);
            }
            for [i, j] in selection.edges {
                b.link(ids[&i], ids[&j])
            }
            return Ok(Value::Board(Rc::new(b)));
        }
        _ => unreachable!(),
    };
    if depth > 64 {
        return Err("Product selector nesting is too deep.".into());
    }
    Ok(Value::Product(Rc::new(Filter { depth, op })))
}

#[derive(Default)]
struct Selection {
    nodes: BTreeSet<Tuple>,
    edges: HashSet<[Tuple; 2]>,
}
impl Op {
    fn evaluate(&self, cx: &mut Context, boards: &[&Board]) -> Result<Selection> {
        cx.spend(1)?;
        match self {
            Self::All => expand(cx, boards, None),
            Self::Base(k, first, second) => {
                let b = boards
                    .get(*k)
                    .ok_or("Product factor index out of bounds.")?;
                let mut nodes = BTreeSet::new();
                let mut edges = BTreeSet::new();
                for sel in std::iter::once(first).chain(second) {
                    if !matches!(sel.kind, Kind::Node | Kind::Edge) {
                        return Err("psBase needs a node or edge selector.".into());
                    }
                    for item in sel.select(cx, b)? {
                        nodes.extend(item.iter().copied());
                        if sel.kind == Kind::Edge {
                            edges.insert([item[0], item[1]]);
                        }
                    }
                }
                let edges = (second.is_some() || first.kind == Kind::Edge).then_some(edges);
                expand(
                    cx,
                    boards,
                    Some(Restriction {
                        factor: *k,
                        nodes,
                        edges,
                    }),
                )
            }
            Self::Union(items) => {
                let mut union = Selection::default();
                for item in items {
                    let s = item.op.evaluate(cx, boards)?;
                    union.nodes.extend(s.nodes);
                    limits::check_size(union.nodes.len())?;
                    union.edges.extend(s.edges);
                }
                Ok(union)
            }
            Self::Inter(items) => {
                let Some((first, rest)) = items.split_first() else {
                    return expand(cx, boards, None);
                };
                let mut s = first.op.evaluate(cx, boards)?;
                for p in rest {
                    let next = p.op.evaluate(cx, boards)?;
                    s.nodes.retain(|n| next.nodes.contains(n));
                    s.edges.retain(|e| next.edges.contains(e))
                }
                Ok(s)
            }
            Self::Diff(a, b) => {
                let mut s = a.op.evaluate(cx, boards)?;
                let removed = b.op.evaluate(cx, boards)?;
                s.nodes.retain(|n| !removed.nodes.contains(n));
                s.edges
                    .retain(|[a, b]| s.nodes.contains(a) && s.nodes.contains(b));
                Ok(s)
            }
        }
    }
}
struct Restriction {
    factor: usize,
    nodes: BTreeSet<usize>,
    edges: Option<BTreeSet<[usize; 2]>>,
}
fn expand(
    cx: &mut Context,
    boards: &[&Board],
    restriction: Option<Restriction>,
) -> Result<Selection> {
    let mut s = Selection::default();
    let mut count = 1;
    for (k, b) in boards.iter().enumerate() {
        let n = restriction
            .as_ref()
            .filter(|r| r.factor == k)
            .map_or(b.len(), |r| r.nodes.len());
        if n == 0 {
            return Ok(s);
        }
        count = limits::check_size(count * n)?;
    }
    cx.spend(
        count.saturating_mul(
            boards
                .iter()
                .map(|b| b.dim() + 1)
                .fold(0, usize::saturating_add),
        ),
    )?;
    let axes: Vec<Vec<_>> = boards
        .iter()
        .enumerate()
        .map(|(k, b)| {
            if let Some(r) = restriction.as_ref().filter(|r| r.factor == k) {
                r.nodes.iter().copied().collect()
            } else {
                (0..b.len()).collect()
            }
        })
        .collect();
    for mut i in 0..count {
        let mut tuple = vec![0; boards.len()];
        for (slot, axis) in tuple.iter_mut().zip(&axes).rev() {
            *slot = axis[i % axis.len()];
            i /= axis.len()
        }
        for (k, b) in boards.iter().enumerate() {
            let a = tuple[k];
            let allowed = restriction
                .as_ref()
                .filter(|r| r.factor == k)
                .and_then(|r| r.edges.as_ref());
            let mut add = |j| -> Result<()> {
                cx.spend(tuple.len())?;
                let mut next = tuple.clone();
                next[k] = j;
                s.edges.insert([tuple.clone(), next]);
                Ok(())
            };
            if let Some(edges) = allowed {
                for &[_, j] in edges.range([a, a + 1]..=[a, usize::MAX]) {
                    add(j)?
                }
            } else {
                for &j in b.adj[a].range(a + 1..) {
                    if axes[k].binary_search(&j).is_ok() {
                        add(j)?
                    }
                }
            }
        }
        s.nodes.insert(tuple);
    }
    Ok(s)
}
