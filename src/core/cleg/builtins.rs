use super::*;
use std::collections::BTreeMap;

pub fn call(ev: &mut Evaluator, name: &str, args: &[Value]) -> Result<Value> {
    let cx = &mut ev.cx;
    let value = match name {
        "strB" | "rasterizeString" => {
            let bitmap = ev.fonts.rasterize(cx, args)?;
            if name == "strB" {
                Value::Board(Rc::new(boards::from_bitmap(cx, bitmap)?))
            } else {
                Value::Array(
                    Type::Bool.array(),
                    Rc::new(
                        bitmap
                            .into_iter()
                            .map(|row| {
                                Value::Array(
                                    Type::Bool,
                                    Rc::new(row.into_iter().map(Value::Bool).collect()),
                                )
                            })
                            .collect(),
                    ),
                )
            }
        }
        "prod" | "multiProd" | "psAll" | "psBase" | "psBaseNE" | "psInter" | "psUnion"
        | "psDiff" => return products::call(cx, name, args),
        n if n.ends_with('B') => Value::Board(Rc::new(boards::construct(ev, name, args)?)),
        "len" => Value::Num(args[0].list().len() as f64),
        "has" => {
            cx.spend(args[0].list().len())?;
            let key = args[1].key();
            Value::Bool(args[0].list().iter().any(|v| v.key() == key))
        }
        "toSet" => {
            let Value::Array(t, a) = &args[0] else {
                unreachable!()
            };
            cx.spend(a.len())?;
            Value::set(t.clone(), a.as_ref().clone())
        }
        "randRmN" | "randRmP" | "randTakeN" | "randTakeP" => {
            let Value::Set(t, a) = &args[0] else {
                unreachable!()
            };
            cx.spend(a.len())?;
            let items: BTreeMap<_, _> = a.iter().map(|v| (v.key(), v)).collect();
            let keys = cx.sample(
                items.keys().cloned().collect(),
                name.ends_with('P'),
                args[1].num(),
                name.starts_with("randTake"),
            )?;
            Value::Set(
                t.clone(),
                Rc::new(keys.iter().map(|k| items[k].clone()).collect()),
            )
        }
        "range" => range(cx, args)?,
        "mkTri" | "mkEdge" | "mkQuad" | "mkSimp" => shape(name, args)?,
        "mkSel" => Value::Sel(selectors::argument(&args[0], None)?),
        "selectNode" | "selectEdge" | "selectQuad" | "selectTriangle" | "selectSimp" => {
            let want = match name {
                "selectNode" => Some(Kind::Node),
                "selectEdge" => Some(Kind::Edge),
                "selectQuad" => Some(Kind::Quad),
                "selectTriangle" => Some(Kind::Simp(2)),
                _ => None,
            };
            let sel = selectors::argument(&args[0], want)?;
            if want.is_none() && !matches!(sel.kind, Kind::Simp(_)) {
                return Err("selectSimp expects a simplex selector.".into());
            }
            let items = sel
                .select(cx, args[1].graph())?
                .into_iter()
                .map(|p| {
                    if sel.kind == Kind::Node {
                        Value::Num(p[0] as f64)
                    } else {
                        Value::Shape(sel.kind, p.into())
                    }
                })
                .collect();
            Value::set(sel.kind.ty(), items)
        }
        "min" | "max" => {
            let values = if matches!(args[0], Value::Array(..)) {
                args[0].list()
            } else {
                args
            };
            let op = if name == "min" { f64::min } else { f64::max };
            Value::Num(
                values
                    .iter()
                    .map(Value::num)
                    .reduce(op)
                    .ok_or("min and max need at least one number.")?,
            )
        }
        "randInt" => {
            let (a, b) = (args[0].num(), args[1].num());
            if !safe(a) || !safe(b) || a > b {
                return Err("randInt needs ordered integer bounds.".into());
            }
            Value::Num(a + (cx.random()? * (b - a + 1.)).floor())
        }
        "randReal" => {
            let (a, b) = (args[0].num(), args[1].num());
            if !a.is_finite() || !b.is_finite() || a > b {
                return Err("randReal needs ordered finite bounds.".into());
            }
            let t = cx.random()?;
            Value::Num(((1. - t) * a + t * b).clamp(a, b))
        }
        "abs" | "sqrt" | "trunc" | "round" | "pow" | "sin" | "cos" | "tan" | "cot" | "sec"
        | "csc" => {
            let x = args[0].num();
            Value::Num(match name {
                "abs" => x.abs(),
                "sqrt" if x < 0. => return Err("sqrt needs a nonnegative argument.".into()),
                "sqrt" => x.sqrt(),
                "trunc" => x.trunc(),
                "round" => {
                    if x - x.floor() < 0.5 {
                        x.floor()
                    } else {
                        x.ceil()
                    }
                }
                "pow" => libm::pow(x, args[1].num()),
                "sin" => libm::sin(x),
                "cos" => libm::cos(x),
                "tan" => libm::tan(x),
                "cot" => 1. / libm::tan(x),
                "sec" => 1. / libm::cos(x),
                _ => 1. / libm::sin(x),
            })
        }
        _ => return modifiers::call(cx, name, args),
    };
    if let Value::Board(b) = &value {
        ev.cx.account(b)?;
    }
    Ok(value)
}
fn safe(n: f64) -> bool {
    n.fract() == 0. && n.abs() <= 9007199254740991.
}
fn range(cx: &mut Context, args: &[Value]) -> Result<Value> {
    if !args.iter().all(|v| safe(v.num())) {
        return Err("range needs integer arguments.".into());
    }
    let (start, end, step) = match args {
        [n] => (0., n.num(), 1.),
        [a, b] => (a.num(), b.num(), 1.),
        [a, b, c] => (a.num(), b.num(), c.num()),
        _ => unreachable!(),
    };
    if step == 0. {
        return Err("range needs a nonzero step.".into());
    }
    let count = ((end - start) / step).ceil() as usize;
    cx.spend(count)?;
    Ok(Value::Array(
        Type::Number,
        Rc::new(
            (0..count)
                .map(|i| Value::Num(start + i as f64 * step))
                .collect(),
        ),
    ))
}
fn shape(name: &str, args: &[Value]) -> Result<Value> {
    let mut ids = args.iter().map(Value::int).collect::<Result<Vec<_>>>()?;
    if name == "mkQuad" {
        let first = ids.iter().enumerate().min_by_key(|(_, v)| *v).unwrap().0;
        ids.rotate_left(first);
        if ids[1] > ids[3] {
            ids.swap(1, 3)
        }
        Ok(Value::Shape(Kind::Quad, ids.into()))
    } else {
        ids.sort_unstable();
        Ok(Value::Shape(
            if ids.len() == 2 {
                Kind::Edge
            } else {
                Kind::Simp(ids.len() - 1)
            },
            ids.into(),
        ))
    }
}
