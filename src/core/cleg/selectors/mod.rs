//! Typed selections shared by Cleg expressions, graph modifiers and face queries.
use super::*;
use std::cmp::Ordering;
mod parse;
mod topology;
pub use parse::parse;
type Items = Vec<Vec<usize>>;

#[derive(Clone, Copy, PartialEq, Debug)]
pub enum Kind {
    Node,
    Edge,
    Simp(usize),
    Quad,
}
impl Kind {
    pub fn ty(self) -> Type {
        match self {
            Self::Node => Type::Number,
            Self::Edge => Type::Edge,
            Self::Simp(_) => Type::Simp,
            Self::Quad => Type::Quad,
        }
    }
}
use Kind::*;

pub struct Selector {
    pub kind: Kind,
    op: Op,
}
enum Op {
    All,
    None,
    Raw(Items),
    Degree(Ordering, usize),
    Union(Vec<Selector>),
    Inter(Vec<Selector>),
    Diff(Box<Selector>, Box<Selector>),
    Complement(Box<Selector>),
    More(usize, Box<Selector>),
    Random {
        take: bool,
        fraction: bool,
        amount: f64,
        source: Box<Selector>,
    },
    Convert {
        cmp: Ordering,
        n: usize,
        complement: bool,
        source: Box<Selector>,
    },
}
pub fn argument(v: &Value, want: Option<Kind>) -> Result<Rc<Selector>> {
    let sel = match v {
        Value::Sel(s) => s.clone(),
        Value::Text(t) => Rc::new(parse(t)?),
        Value::Set(t, items) => {
            let kind = match t {
                Type::Number => Node,
                Type::Edge => Edge,
                Type::Quad => Quad,
                Type::Simp => match (items.first(), want) {
                    (Some(Value::Shape(k, _)), _) => *k,
                    (_, Some(k @ Simp(_))) => k,
                    _ => return Err("Cannot infer the dimension of an empty simplex set.".into()),
                },
                _ => return Err("Expected a set of vertices, edges, simplices or quads.".into()),
            };
            let mut raw = vec![];
            for item in items.iter() {
                match item {
                    Value::Shape(k, p) if *k == kind => raw.push(p.to_vec()),
                    Value::Num(_) => raw.push(vec![item.int()?]),
                    _ => return Err("A simplex selector needs a uniform dimension.".into()),
                }
            }
            Rc::new(Selector {
                kind,
                op: Op::Raw(raw),
            })
        }
        _ => return Err("Expected a Cleg selector.".into()),
    };
    if let Some(k) = want {
        if k != sel.kind {
            return Err(format!("Expected a {k:?} selector, got {:?}.", sel.kind));
        }
    }
    Ok(sel)
}
pub fn optional(v: Option<&Value>, want: Kind) -> Result<Rc<Selector>> {
    match v {
        Some(v) => argument(v, Some(want)),
        None => Ok(Rc::new(Selector {
            kind: want,
            op: Op::All,
        })),
    }
}
fn difference(mut a: Items, b: Items, intersect: bool) -> Items {
    let keys: HashSet<_> = b.into_iter().collect();
    a.retain(|item| keys.contains(item) == intersect);
    a
}
impl Selector {
    pub fn select(&self, cx: &mut Context, b: &Board) -> Result<Items> {
        cx.spend(1)?;
        let all = |cx: &mut Context| topology::enumerate(cx, b, self.kind);
        let items = match &self.op {
            Op::All => all(cx)?,
            Op::None => vec![],
            Op::Raw(items) => {
                if items.iter().flatten().any(|&i| i >= b.len()) {
                    return Err("Selected vertex is outside the board.".into());
                }
                items.clone()
            }
            Op::Degree(cmp, n) => b
                .adj
                .iter()
                .enumerate()
                .filter(|(_, v)| v.len().cmp(n) == *cmp)
                .map(|(i, _)| vec![i])
                .collect(),
            Op::Union(parts) => {
                let mut seen = HashSet::new();
                let mut out = vec![];
                for part in parts {
                    for item in part.select(cx, b)? {
                        if seen.insert(item.clone()) {
                            out.push(item)
                        }
                    }
                }
                out
            }
            Op::Inter(parts) => {
                let mut acc = parts[0].select(cx, b)?;
                for part in &parts[1..] {
                    acc = difference(acc, part.select(cx, b)?, true)
                }
                acc
            }
            Op::Diff(a, d) => difference(a.select(cx, b)?, d.select(cx, b)?, false),
            Op::Complement(part) => difference(all(cx)?, part.select(cx, b)?, false),
            Op::More(steps, source) => {
                let items = source.select(cx, b)?;
                topology::expand(cx, b, self.kind, items, *steps)?
            }
            Op::Random {
                take,
                fraction,
                amount,
                source,
            } => {
                let items = source.select(cx, b)?;
                cx.sample(items, *fraction, *amount, *take)?
            }
            Op::Convert {
                cmp,
                n,
                complement,
                source,
            } => {
                let targets = all(cx)?;
                let keys: HashSet<_> = source.select(cx, b)?.into_iter().collect();
                let from = topology::enumerate(cx, b, source.kind)?;
                cx.spend(targets.len().saturating_mul(from.len()))?;
                let sources: Vec<_> = from
                    .into_iter()
                    .filter(|s| keys.contains(s) != *complement)
                    .collect();
                targets
                    .into_iter()
                    .filter(|t| {
                        sources
                            .iter()
                            .filter(|s| {
                                let (small, large) =
                                    if s.len() <= t.len() { (*s, t) } else { (t, *s) };
                                small.iter().all(|v| large.contains(v))
                            })
                            .count()
                            .cmp(n)
                            == *cmp
                    })
                    .collect()
            }
        };
        cx.spend(items.len())?;
        Ok(items)
    }
}
