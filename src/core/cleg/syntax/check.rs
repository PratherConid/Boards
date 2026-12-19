use super::{builtin, signatures, Expr, HashMap, Program, Result, Stmt, Type};
use Type::*;

pub fn check(p: &Program) -> Result<()> {
    let functions: HashMap<_, _> = p
        .functions
        .iter()
        .map(|(name, f)| {
            (
                name.clone(),
                Function(
                    f.params.iter().map(|(t, _)| t.clone()).collect(),
                    Box::new(f.result.clone()),
                ),
            )
        })
        .collect();
    let mut check = Checker {
        functions,
        env: vec![],
        result: Board,
    };
    for f in p.functions.values() {
        let mut names = std::collections::HashSet::new();
        for (_, name) in &f.params {
            if !names.insert(name) {
                return Err(format!("Duplicate Cleg parameter '{name}'."));
            }
        }
        check.result = f.result.clone();
        check.env.push(
            f.params
                .iter()
                .map(|(t, n)| (n.clone(), t.clone()))
                .collect(),
        );
        check.block(&f.body, false)?;
        check.env.pop();
    }
    check.env.push(HashMap::new());
    let Some((Stmt::Eval(last), rest)) = p.body.split_last() else {
        return Err("The last top-level statement must be an expression.".into());
    };
    for s in rest {
        check.stmt(s, false)?
    }
    let ty = check.expr(last)?;
    if ty != Board {
        return Err(format!(
            "A board description must produce an egr, got {ty}."
        ));
    }
    Ok(())
}
struct Checker {
    functions: HashMap<String, Type>,
    env: Vec<HashMap<String, Type>>,
    result: Type,
}
fn expect(got: Type, want: &Type) -> Result<()> {
    if &got == want {
        Ok(())
    } else {
        Err(format!("Expected {want}, got {got}."))
    }
}
impl Checker {
    fn lookup(&self, name: &str) -> Option<&Type> {
        self.env.iter().rev().find_map(|s| s.get(name))
    }
    fn block(&mut self, body: &[Stmt], in_loop: bool) -> Result<()> {
        self.env.push(HashMap::new());
        for s in body {
            self.stmt(s, in_loop)?
        }
        self.env.pop();
        Ok(())
    }
    fn stmt(&mut self, s: &Stmt, in_loop: bool) -> Result<()> {
        match s {
            Stmt::Declare(ty, n, e) => {
                expect(self.expr(e)?, ty).map_err(|e| format!("In declaration of '{n}': {e}"))?;
                if self
                    .env
                    .last_mut()
                    .unwrap()
                    .insert(n.clone(), ty.clone())
                    .is_some()
                {
                    return Err(format!("'{n}' already declared in this scope."));
                }
            }
            Stmt::Assign(n, idx, e) => {
                let mut ty = self
                    .lookup(n)
                    .ok_or_else(|| format!("Assignment to undeclared variable '{n}'."))?;
                for i in idx {
                    expect(self.expr(i)?, &Number)?;
                    let Array(inner) = ty else {
                        return Err(format!("Too many indices for '{n}'."));
                    };
                    ty = inner
                }
                expect(self.expr(e)?, ty)?
            }
            Stmt::Block(b) => self.block(b, in_loop)?,
            Stmt::If(c, a, b) => {
                expect(self.expr(c)?, &Bool)?;
                self.block(a, in_loop)?;
                if let Some(otherwise) = b {
                    self.stmt(otherwise, in_loop)?;
                }
            }
            Stmt::Loop(_, init, c, step, b) => {
                self.env.push(HashMap::new());
                if let Some(s) = init {
                    self.stmt(s, in_loop)?
                }
                if let Some(c) = c {
                    expect(self.expr(c)?, &Bool)?
                }
                if let Some(s) = step {
                    self.stmt(s, in_loop)?
                }
                self.block(b, true)?;
                self.env.pop();
            }
            Stmt::Return(e) => expect(self.expr(e)?, &self.result)?,
            Stmt::Break | Stmt::Continue => {
                if !in_loop {
                    return Err("Loop control outside a loop.".into());
                }
            }
            Stmt::Eval(e) => {
                self.expr(e)?;
            }
        }
        Ok(())
    }
    fn expr(&self, e: &Expr) -> Result<Type> {
        match e {
            Expr::Text(_) => Ok(Text),
            Expr::Num(_) => Ok(Number),
            Expr::Bool(_) => Ok(Bool),
            Expr::Name(n) => self
                .lookup(n)
                .or_else(|| self.functions.get(n))
                .cloned()
                .ok_or_else(|| format!("Undeclared variable '{n}'.")),
            Expr::Nil(ty) => Ok(ty.clone().array()),
            Expr::List(set, elems) => {
                let (first, rest) = elems
                    .split_first()
                    .ok_or("Cannot infer element type of empty literal.")?;
                let ty = self.expr(first)?;
                for e in rest {
                    expect(self.expr(e)?, &ty)?
                }
                if *set {
                    ty.set()
                } else {
                    Ok(ty.array())
                }
            }
            Expr::Unary(op, e) => {
                let ty = if op == "!" { Bool } else { Number };
                expect(self.expr(e)?, &ty)?;
                Ok(ty)
            }
            Expr::Index(a, i) => {
                expect(self.expr(i)?, &Number)?;
                if let Array(t) = self.expr(a)? {
                    Ok(*t)
                } else {
                    Err("Indexing requires an array.".into())
                }
            }
            Expr::Call(n, args) => {
                if builtin(n)
                    && (!args.iter().any(|e| matches!(e, Expr::Hole)) || self.lookup(n).is_none())
                {
                    let types = args
                        .iter()
                        .map(|e| self.expr(e))
                        .collect::<Result<Vec<_>>>()?;
                    return signatures::signature(n, &types).unwrap();
                }
                let Some(Function(params, result)) =
                    self.lookup(n).or_else(|| self.functions.get(n))
                else {
                    return Err(format!("Unknown or non-callable function '{n}'."));
                };
                if params.len() != args.len() {
                    return Err(format!("'{n}' expects {} arguments.", params.len()));
                }
                let mut holes = vec![];
                for (v, t) in args.iter().zip(params) {
                    if matches!(v, Expr::Hole) {
                        holes.push(t.clone())
                    } else {
                        expect(self.expr(v)?, t)?
                    }
                }
                Ok(if holes.is_empty() {
                    *result.clone()
                } else {
                    Function(holes, result.clone())
                })
            }
            Expr::Binary(op, l, r) => binary(op, self.expr(l)?, self.expr(r)?),
            Expr::Hole => Err("Partial application requires a Cleg function.".into()),
        }
    }
}
fn binary(op: &str, l: Type, r: Type) -> Result<Type> {
    match (op, &l, &r) {
        ("+" | "-" | "*" | "/" | "%", Number, Number) => Ok(Number),
        ("+", Text, Text | Number) | ("+", Number, Text) => Ok(Text),
        ("*", Text | Array(_), Number) => Ok(l),
        ("*", Number, Text | Array(_)) => Ok(r),
        ("+", Array(_), _) | ("+" | "-" | "*", Set(_), _) if l == r => Ok(l),
        ("&&" | "||", Bool, Bool) => Ok(Bool),
        ("==" | "!=" | "<" | ">" | "<=" | ">=", Number | Bool, _) if l == r => Ok(Bool),
        _ => Err(format!("Operator '{op}' is undefined for {l} and {r}.")),
    }
}
