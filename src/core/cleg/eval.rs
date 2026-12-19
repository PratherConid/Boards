use super::*;
use syntax::{Expr, Stmt};
use value::Function;

type Env = Vec<HashMap<String, Value>>;
enum Flow {
    Next,
    Break,
    Continue,
    Return(Value),
}
pub struct Evaluator<'a> {
    pub cx: Context,
    pub fonts: &'a mut fonts::Fonts,
    program: &'a Program,
    nesting: usize,
}
impl<'a> Evaluator<'a> {
    pub fn run(
        program: &'a Program,
        seed: Option<u32>,
        fonts: &'a mut fonts::Fonts,
    ) -> Result<Rc<Board>> {
        let mut run = Self {
            cx: Context::new(seed),
            program,
            fonts,
            nesting: 0,
        };
        let mut env = vec![HashMap::new()];
        let (last, body) = program.body.split_last().unwrap();
        for stmt in body {
            run.stmt(stmt, &mut env)?;
        }
        if let Stmt::Eval(e) = last {
            if let Value::Board(b) = run.expr(e, &mut env)? {
                return Ok(b);
            }
        }
        Err("A Cleg program must produce an egr.".into())
    }
    fn block(&mut self, body: &[Stmt], env: &mut Env) -> Result<Flow> {
        env.push(HashMap::new());
        let mut flow = Flow::Next;
        for s in body {
            flow = self.stmt(s, env)?;
            if !matches!(flow, Flow::Next) {
                break;
            }
        }
        env.pop();
        Ok(flow)
    }
    fn stmt(&mut self, s: &Stmt, env: &mut Env) -> Result<Flow> {
        self.cx.spend(1)?;
        match s {
            Stmt::Declare(_, n, e) => {
                let v = self.expr(e, env)?;
                env.last_mut().unwrap().insert(n.clone(), v);
            }
            Stmt::Assign(n, indices, e) => {
                let v = self.expr(e, env)?;
                let idx = indices
                    .iter()
                    .map(|i| self.expr(i, env)?.int())
                    .collect::<Result<Vec<_>>>()?;
                let mut slot = env.iter_mut().rev().find_map(|s| s.get_mut(n)).unwrap();
                for i in idx {
                    let Value::Array(_, a) = slot else {
                        unreachable!()
                    };
                    if Rc::strong_count(a) > 1 {
                        self.cx.spend(a.len())?
                    }
                    slot = Rc::make_mut(a)
                        .get_mut(i)
                        .ok_or("Cleg array index out of bounds.")?;
                }
                *slot = v;
            }
            Stmt::Eval(e) => {
                self.expr(e, env)?;
            }
            Stmt::Block(b) => return self.block(b, env),
            Stmt::If(c, a, b) => {
                if self.expr(c, env)?.boolean() {
                    return self.block(a, env);
                }
                if let Some(otherwise) = b.as_deref() {
                    return match otherwise {
                        Stmt::Block(body) => self.block(body, env),
                        stmt => self.stmt(stmt, env),
                    };
                }
            }
            Stmt::Loop(_, init, cond, update, body) => {
                env.push(HashMap::new());
                if let Some(init) = init {
                    self.stmt(init, env)?;
                }
                loop {
                    if let Some(c) = cond {
                        if !self.expr(c, env)?.boolean() {
                            break;
                        }
                    }
                    self.cx.spend(1)?;
                    match self.block(body, env)? {
                        Flow::Break => break,
                        Flow::Next | Flow::Continue => {}
                        flow => {
                            env.pop();
                            return Ok(flow);
                        }
                    }
                    if let Some(s) = update {
                        self.stmt(s, env)?;
                    }
                }
                env.pop();
            }
            Stmt::Break => return Ok(Flow::Break),
            Stmt::Continue => return Ok(Flow::Continue),
            Stmt::Return(e) => return Ok(Flow::Return(self.expr(e, env)?)),
        }
        Ok(Flow::Next)
    }
    fn lookup(&self, n: &str, env: &Env) -> Value {
        if let Some(v) = env.iter().rev().find_map(|s| s.get(n)) {
            return v.clone();
        }
        Value::Func(Rc::new(Function {
            name: n.into(),
            bound: vec![None; self.program.functions[n].params.len()],
        }))
    }
    fn expr(&mut self, e: &Expr, env: &mut Env) -> Result<Value> {
        self.cx.spend(1)?;
        // Limit the entire evaluation stack, including recursive calls nested
        // inside expressions or callbacks.
        if self.nesting >= 128 {
            return Err("Cleg expression nesting is too deep.".into());
        }
        self.nesting += 1;
        let result = self.evaluate(e, env);
        self.nesting -= 1;
        result
    }
    fn evaluate(&mut self, e: &Expr, env: &mut Env) -> Result<Value> {
        match e {
            Expr::Num(n) => Ok(Value::Num(*n)),
            Expr::Text(t) => Ok(Value::Text(t.as_str().into())),
            Expr::Bool(b) => Ok(Value::Bool(*b)),
            Expr::Name(n) => Ok(self.lookup(n, env)),
            Expr::Nil(t) => Ok(Value::Array(t.clone(), Rc::default())),
            Expr::List(set, items) => {
                let items = items
                    .iter()
                    .map(|i| self.expr(i, env))
                    .collect::<Result<Vec<_>>>()?;
                let t = items[0].ty(self.program);
                Ok(if *set {
                    Value::set(t, items)
                } else {
                    Value::Array(t, Rc::new(items))
                })
            }
            Expr::Index(a, i) => {
                let a = self.expr(a, env)?;
                let i = self.expr(i, env)?.int()?;
                a.list().get(i).cloned().ok_or_else(|| {
                    format!(
                        "Array index {i} out of bounds for length {}.",
                        a.list().len()
                    )
                })
            }
            Expr::Unary(op, e) => {
                let v = self.expr(e, env)?;
                Ok(if op == "!" {
                    Value::Bool(!v.boolean())
                } else {
                    Value::Num(-v.num())
                })
            }
            Expr::Binary(op, l, r) => {
                let l = self.expr(l, env)?;
                if op == "&&" || op == "||" {
                    return if l.boolean() == (op == "||") {
                        Ok(l)
                    } else {
                        self.expr(r, env)
                    };
                }
                let r = self.expr(r, env)?;
                value::binary(&mut self.cx, op, l, r)
            }
            Expr::Call(n, args) => {
                if args.iter().any(|e| matches!(e, Expr::Hole)) {
                    let Value::Func(mut f) = self.lookup(n, env) else {
                        unreachable!()
                    };
                    for (slot, e) in Rc::make_mut(&mut f)
                        .bound
                        .iter_mut()
                        .filter(|v| v.is_none())
                        .zip(args)
                    {
                        if !matches!(e, Expr::Hole) {
                            *slot = Some(self.expr(e, env)?)
                        }
                    }
                    return Ok(Value::Func(f));
                }
                let args = args
                    .iter()
                    .map(|e| self.expr(e, env))
                    .collect::<Result<Vec<_>>>()?;
                if !self.program.functions.contains_key(n) && syntax::builtin(n) {
                    return builtins::call(self, n, &args);
                }
                self.invoke(&self.lookup(n, env), args)
            }
            Expr::Hole => unreachable!(),
        }
    }
    pub fn invoke(&mut self, func: &Value, args: Vec<Value>) -> Result<Value> {
        let Value::Func(f) = func else { unreachable!() };
        let def = &self.program.functions[&f.name];
        let mut args = args.into_iter();
        let params = def
            .params
            .iter()
            .zip(&f.bound)
            .map(|((_, n), v)| (n.clone(), v.clone().unwrap_or_else(|| args.next().unwrap())))
            .collect();
        let result = self.block(&def.body, &mut vec![params])?;
        if let Flow::Return(v) = result {
            Ok(v)
        } else {
            Err(format!("Function '{}' ended without a return.", f.name))
        }
    }
}
