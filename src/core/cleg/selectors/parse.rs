use super::*;

pub fn parse(s: &str) -> Result<Selector> {
    limits::source_limit(s)?;
    let tokens = s.replace('(', " ( ").replace(')', " ) ");
    let mut p = Parser(tokens.split_whitespace().peekable());
    let sel = p.expr(0)?;
    if p.0.next().is_some() {
        return Err("Unexpected trailing selector input.".into());
    }
    Ok(sel)
}
struct Parser<'a>(std::iter::Peekable<std::str::SplitWhitespace<'a>>);
fn cmp(op: &str) -> Result<Ordering> {
    match op {
        "lt" => Ok(Ordering::Less),
        "gt" => Ok(Ordering::Greater),
        "eq" => Ok(Ordering::Equal),
        _ => Err("Expected lt, gt or eq.".into()),
    }
}
impl<'a> Parser<'a> {
    fn token(&mut self) -> Result<&'a str> {
        self.0
            .next()
            .ok_or_else(|| "Unexpected end of selector.".into())
    }
    fn eat(&mut self, t: &str) -> Result<()> {
        let actual = self.token()?;
        if actual != t {
            return Err(format!("Expected '{t}' in selector, got '{actual}'."));
        }
        Ok(())
    }
    fn number(&mut self) -> Result<f64> {
        self.token()?
            .parse::<f64>()
            .ok()
            .filter(|n| n.is_finite() && *n >= 0.)
            .ok_or_else(|| "Expected a nonnegative selector argument.".into())
    }
    fn count(&mut self) -> Result<usize> {
        value::integer(self.number()?)
    }
    fn kind(&mut self) -> Result<Kind> {
        Ok(match self.token()? {
            "node" => Node,
            "edge" => Edge,
            "quad" => Quad,
            "tri" => Simp(2),
            "simp" => {
                let n = self.count()?;
                if n < 2 {
                    return Err("Simplex dimension must be at least 2.".into());
                }
                Simp(n)
            }
            t => return Err(format!("Unknown selector kind '{t}'.")),
        })
    }
    fn expr(&mut self, depth: usize) -> Result<Selector> {
        if depth >= 64 {
            return Err("Selector nesting is too deep.".into());
        }
        self.eat("(")?;
        let op = self.token()?;
        let child = |p: &mut Self| p.expr(depth + 1).map(Box::new);
        let (kind, op) = match op {
            "all" => (self.kind()?, Op::All),
            "none" => (self.kind()?, Op::None),
            "deg" => (Node, Op::Degree(cmp(self.token()?)?, self.count()?)),
            "union" | "inter" | "diff" => {
                let first = self.expr(depth + 1)?;
                let kind = first.kind;
                let mut items = vec![first];
                while self.0.peek() != Some(&")") {
                    let next = self.expr(depth + 1)?;
                    if next.kind != kind {
                        return Err("Selector operands must have the same kind.".into());
                    }
                    items.push(next)
                }
                (
                    kind,
                    match op {
                        "union" => Op::Union(items),
                        "inter" => Op::Inter(items),
                        _ if items.len() == 2 => {
                            let b = items.pop().unwrap();
                            Op::Diff(Box::new(items.pop().unwrap()), Box::new(b))
                        }
                        _ => return Err("diff requires exactly two selectors.".into()),
                    },
                )
            }
            "compl" => {
                let a = child(self)?;
                (a.kind, Op::Complement(a))
            }
            "more" => {
                let steps = if self.0.peek() == Some(&"(") {
                    1
                } else {
                    self.count()?
                };
                let a = child(self)?;
                if !matches!(a.kind, Node | Edge) {
                    return Err("more needs a node or edge selector.".into());
                }
                (a.kind, Op::More(steps, a))
            }
            "conva" | "conve" | "convlt" | "conveq" | "convgt" | "convclt" | "convceq"
            | "convcgt" => {
                let to = self.kind()?;
                let (cmp, n, complement) = match op {
                    "conva" => (Ordering::Equal, 0, true),
                    "conve" => (Ordering::Greater, 0, false),
                    _ => (
                        cmp(&op[op.len() - 2..])?,
                        self.count()?,
                        op.starts_with("convc"),
                    ),
                };
                let source = child(self)?;
                if matches!((source.kind, to), (Simp(_), Quad) | (Quad, Simp(_))) {
                    return Err("Cannot convert between simplices and quads.".into());
                }
                if to == source.kind && matches!(op, "conva" | "conve") {
                    self.eat(")")?;
                    return Ok(*source);
                }
                (
                    to,
                    Op::Convert {
                        cmp,
                        n,
                        complement,
                        source,
                    },
                )
            }
            "rrmn" | "rrmp" | "rpkn" | "rpkp" => {
                let fraction = op.ends_with('p');
                let amount = if fraction {
                    self.number()?
                } else {
                    self.count()? as f64
                };
                let source = child(self)?;
                (
                    source.kind,
                    Op::Random {
                        take: op.starts_with("rpk"),
                        fraction,
                        amount,
                        source,
                    },
                )
            }
            _ => return Err(format!("Unknown selector operator '{op}'.")),
        };
        self.eat(")")?;
        Ok(Selector { kind, op })
    }
}
