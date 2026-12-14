use super::boards::distance2;
use super::*;
use selectors::{argument, optional};

mod forms;
mod hull;
mod transforms;

#[derive(Clone, Copy, PartialEq)]
enum Pattern {
    Triangle,
    Square,
    Diagonal,
    Knight,
    Bishop,
}
#[derive(Clone)]
pub struct Form(Pattern, Rc<Selector>);
#[derive(Clone, Copy, PartialEq)]
enum Change {
    Centralize,
    Centering,
    Octarize,
}
#[derive(Clone)]
pub struct Replacement(Change, Rc<Selector>);
pub enum Modifier {
    Scale(f64),
    Global,
    Split(usize),
    Merge(f64),
    Induce(Rc<Selector>),
    Rectify,
    Truncate,
    Fill(usize, Vec<Form>),
    Replace(Vec<Replacement>),
}

fn form(name: &str, v: Option<&Value>) -> Result<Form> {
    let pattern = match name {
        "triForm" | "triangleForm" => Pattern::Triangle,
        "quadForm" => Pattern::Square,
        "quadDiagForm" => Pattern::Diagonal,
        "quadKnightForm" => Pattern::Knight,
        "quadBishopForm" => Pattern::Bishop,
        _ => return Err(format!("Unknown form '{name}'.")),
    };
    let kind = if pattern == Pattern::Triangle {
        Kind::Simp(2)
    } else {
        Kind::Quad
    };
    Ok(Form(pattern, optional(v, kind)?))
}

fn replacement(name: &str, v: Option<&Value>, dim: Option<usize>) -> Result<Replacement> {
    let change = match name {
        "quadCentering" | "simpCentering" | "triCentering" => Change::Centering,
        "quadCentralize" | "simpCentralize" | "triCentralize" => Change::Centralize,
        "quadOctarize" => Change::Octarize,
        _ => return Err(format!("Unknown local replacement '{name}'.")),
    };
    let sel = if name.starts_with("quad") {
        optional(v, Kind::Quad)?
    } else if name.starts_with("tri") {
        optional(v, Kind::Simp(2))?
    } else if let Some(n) = dim {
        if n < 2 {
            return Err("A simplex needs dimension at least two.".into());
        }
        optional(v, Kind::Simp(n))?
    } else {
        let s = argument(v.ok_or("Missing simplex selector.")?, None)?;
        if !matches!(s.kind, Kind::Simp(_)) {
            return Err("Expected a simplex selector.".into());
        }
        s
    };
    Ok(Replacement(change, sel))
}
pub fn call(cx: &mut Context, name: &str, args: &[Value]) -> Result<Value> {
    use Modifier::*;
    let modifier = match name {
        "modify" => {
            let Value::Board(mut b) = args[1].clone() else {
                unreachable!()
            };
            for v in args[0].list() {
                let Value::Mod(m) = v else { unreachable!() };
                cx.spend(b.len().saturating_mul(b.dim().max(1)))?;
                b = Rc::new(m.apply(cx, &b)?);
                cx.account(&b)?;
            }
            return Ok(Value::Board(b));
        }
        "nis" | "eis" => Induce(argument(
            &args[0],
            Some(if name == "nis" {
                Kind::Node
            } else {
                Kind::Edge
            }),
        )?),
        "scale" => Scale(args[0].num()),
        "edgeSplit" => Split(args[0].int()?),
        "mergeClose" => Merge(args[0].num()),
        "globalCentralize" => Global,
        "truncate" => Truncate,
        "rectify" => Rectify,
        "mkFormSel" => return Ok(Value::Form(form(args[0].text(), args.get(1))?)),
        "mkLRS" => {
            return Ok(Value::Replacement(replacement(
                args[0].text(),
                args.get(1),
                None,
            )?))
        }
        "form" => Fill(
            args[0].int()?,
            args[1]
                .list()
                .iter()
                .map(|v| {
                    let Value::Form(f) = v else { unreachable!() };
                    f.clone()
                })
                .collect(),
        ),
        "localReplace" => Replace(
            args[0]
                .list()
                .iter()
                .map(|v| {
                    let Value::Replacement(r) = v else {
                        unreachable!()
                    };
                    r.clone()
                })
                .collect(),
        ),
        "simpCentralize" | "simpCentering" => {
            Replace(vec![replacement(name, args.get(1), Some(args[0].int()?))?])
        }
        n if n.ends_with("Form") => Fill(args[0].int()?, vec![form(n, args.get(1))?]),
        _ => Replace(vec![replacement(name, args.first(), None)?]),
    };
    Ok(Value::Mod(Rc::new(modifier)))
}
impl Modifier {
    fn apply(&self, cx: &mut Context, b: &Board) -> Result<Board> {
        match self {
            Self::Scale(f) => {
                let mut out = b.clone();
                out.scale(*f);
                Ok(out)
            }
            Self::Global => {
                let mut out = b.clone();
                let hub = out.push(b.center(&(0..b.len()).collect::<Vec<_>>()))?;
                for i in 0..hub {
                    out.link(i, hub)
                }
                Ok(out)
            }
            Self::Induce(sel) => {
                let items = sel.select(cx, b)?;
                let kept: HashSet<_> = items.iter().flatten().copied().collect();
                let keep = |i| kept.contains(&i);
                if sel.kind == Kind::Edge {
                    b.induce(keep, items.iter().map(|e| [e[0], e[1]]))
                } else {
                    b.induce(keep, b.edges())
                }
            }
            Self::Merge(d) => {
                if !d.is_finite() || *d <= 0. {
                    return Err("Merge distance must be positive.".into());
                }
                cx.spend(
                    b.len()
                        .saturating_mul(b.len())
                        .saturating_mul(b.dim())
                        .div_ceil(256),
                )?;
                let pairs = (0..b.len()).flat_map(|i| {
                    (0..i)
                        .filter(move |&j| distance2(&b.pos[i], &b.pos[j]) < d * d)
                        .map(move |j| [i, j])
                });
                b.quotient(pairs)
            }
            Self::Split(n) => transforms::split(cx, b, *n),
            Self::Rectify | Self::Truncate => {
                transforms::cut(cx, b, matches!(self, Self::Truncate))
            }
            Self::Fill(w, forms) => forms::fill(cx, b, *w, forms),
            Self::Replace(parts) => replace(cx, b, parts),
        }
    }
}

fn replace(cx: &mut Context, b: &Board, parts: &[Replacement]) -> Result<Board> {
    let mut out = Board::new(b.pos.clone())?;
    let pad = parts.iter().any(|r| r.0 == Change::Octarize);
    if pad {
        for p in &mut out.pos {
            p.push(0.)
        }
    }
    let mut removed = HashSet::new();
    for Replacement(change, sel) in parts {
        for ids in sel.select(cx, b)? {
            let mut side = |i: usize, j: usize| {
                if *change == Change::Centering {
                    removed.insert([i.min(j), i.max(j)]);
                } else {
                    out.link(i, j)
                }
            };
            for (i, &a) in ids.iter().enumerate() {
                if sel.kind == Kind::Quad {
                    side(a, ids[(i + 1) % 4])
                } else {
                    for &j in &ids[..i] {
                        side(a, j)
                    }
                }
            }
            let center = b.center(&ids);
            let mut hub = |height| {
                let mut p = center.clone();
                if pad {
                    p.push(height)
                }
                let h = out.push(p)?;
                for &v in &ids {
                    out.link(h, v)
                }
                Ok::<_, String>(())
            };
            if *change == Change::Octarize {
                let d = ids
                    .iter()
                    .map(|&i| distance2(&b.pos[i], &center).sqrt() / 4.)
                    .sum::<f64>();
                hub(d)?;
                hub(-d)?
            } else {
                hub(0.)?
            }
        }
    }
    for [i, j] in b.edges() {
        if !removed.contains(&[i, j]) {
            out.link(i, j)
        }
    }
    Ok(out)
}
