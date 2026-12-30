use super::{lexer::Token, *};

struct Parser {
    tokens: Vec<Token>,
    i: usize,
}
pub fn parse(tokens: Vec<Token>) -> Result<Program> {
    let mut p = Parser { tokens, i: 0 };
    let mut functions = BTreeMap::new();
    let mut body = vec![];
    while !p.peek().is_empty() {
        if let Some((ty, name)) = p.declaration(0)? {
            if p.eat("(") {
                let params = p.list(")", |s| Ok((s.ty(0)?, s.ident()?)))?;
                let block = p.block(0)?;
                if builtin(&name) || functions.contains_key(&name) {
                    return Err(format!("Duplicate function '{name}' or builtin shadowed."));
                }
                functions.insert(
                    name,
                    Function {
                        declaration: functions.len(),
                        params,
                        result: ty,
                        body: block,
                    },
                );
                continue;
            }
            p.expect("=")?;
            body.push(Stmt::Declare(ty, name, p.expr(0, 0)?))
        } else {
            body.push(p.simple(false)?)
        }
        if !p.peek().is_empty() || !matches!(body.last(), Some(Stmt::Eval(_))) {
            p.expect(";")?
        }
    }
    let Some(Stmt::Eval(result)) = body.pop() else {
        return Err("The last top-level statement must be an expression.".into());
    };
    Ok(Program {
        functions,
        body,
        result,
    })
}
fn depth(d: usize) -> Result<()> {
    if d > 128 {
        Err("Cleg nesting is too deep.".into())
    } else {
        Ok(())
    }
}
impl Parser {
    fn peek(&self) -> &str {
        &self.tokens[self.i].text
    }
    fn error(&self, msg: &str) -> String {
        format!(
            "Cleg at {}: {msg}, got '{}'.",
            self.tokens[self.i].offset,
            self.peek()
        )
    }
    fn take(&mut self) -> Result<String> {
        if self.peek().is_empty() {
            return Err(self.error("unexpected end"));
        }
        let text = self.peek().to_owned();
        self.i += 1;
        Ok(text)
    }
    fn eat(&mut self, t: &str) -> bool {
        if self.peek() == t {
            self.i += 1;
            true
        } else {
            false
        }
    }
    fn expect(&mut self, t: &str) -> Result<()> {
        if self.eat(t) {
            Ok(())
        } else {
            Err(self.error(&format!("expected '{t}'")))
        }
    }
    fn ident(&mut self) -> Result<String> {
        if self
            .peek()
            .starts_with(|c: char| c.is_ascii_alphabetic() || c == '_')
        {
            self.take()
        } else {
            Err(self.error("expected identifier"))
        }
    }
    fn list<T>(
        &mut self,
        close: &str,
        mut item: impl FnMut(&mut Self) -> Result<T>,
    ) -> Result<Vec<T>> {
        let mut items = vec![];
        if !self.eat(close) {
            loop {
                items.push(item(self)?);
                if !self.eat(",") {
                    break;
                }
            }
            self.expect(close)?
        }
        Ok(items)
    }
    fn ty(&mut self, d: usize) -> Result<Type> {
        depth(d)?;
        let mut ty = if self.eat("(") {
            let mut args = self.list(")", |s| s.ty(d + 1))?;
            if self.eat("->") {
                Type::Function(args, Box::new(self.ty(d + 1)?))
            } else if args.len() == 1 && matches!(args[0], Type::Function(..)) {
                args.remove(0)
            } else {
                return Err(self.error("expected function type"));
            }
        } else {
            let mut ty = Type::named(self.peek()).ok_or_else(|| self.error("expected a type"))?;
            self.i += 1;
            if self.eat("{") {
                self.expect("}")?;
                ty = ty.set()?
            }
            ty
        };
        let mut nesting = d;
        while self.eat("[") {
            nesting += 1;
            depth(nesting)?;
            self.expect("]")?;
            ty = ty.array()
        }
        Ok(ty)
    }
    fn declaration(&mut self, d: usize) -> Result<Option<(Type, String)>> {
        let start = self.i;
        let ty = if self.peek() == "(" {
            match self.ty(d) {
                Ok(t) => t,
                Err(_) => {
                    self.i = start;
                    return Ok(None);
                }
            }
        } else if Type::named(self.peek()).is_some() {
            self.ty(d)?
        } else {
            return Ok(None);
        };
        Ok(Some((ty, self.ident()?)))
    }
    fn simple(&mut self, declare: bool) -> Result<Stmt> {
        if declare {
            if let Some((ty, name)) = self.declaration(0)? {
                self.expect("=")?;
                return Ok(Stmt::Declare(ty, name, self.expr(0, 0)?));
            }
        }
        let mut lhs = self.expr(0, 0)?;
        if !self.eat("=") {
            return Ok(Stmt::Eval(lhs));
        }
        let mut indices = vec![];
        while let Expr::Index(base, idx) = lhs {
            indices.push(*idx);
            lhs = *base
        }
        indices.reverse();
        let Expr::Name(name) = lhs else {
            return Err(self.error("invalid assignment target"));
        };
        Ok(Stmt::Assign(name, indices, self.expr(0, 0)?))
    }
    fn block(&mut self, d: usize) -> Result<Vec<Stmt>> {
        depth(d)?;
        self.expect("{")?;
        let mut block = vec![];
        while !self.eat("}") {
            block.push(self.stmt(d + 1)?)
        }
        Ok(block)
    }
    fn stmt(&mut self, d: usize) -> Result<Stmt> {
        depth(d)?;
        if self.peek() == "{" {
            return Ok(Stmt::Block(self.block(d)?));
        }
        if self.eat("if") {
            self.expect("(")?;
            let cond = self.expr(0, 0)?;
            self.expect(")")?;
            let yes = self.block(d)?;
            let no = if !self.eat("else") {
                None
            } else if self.peek() == "if" {
                Some(Box::new(self.stmt(d + 1)?))
            } else {
                Some(Box::new(Stmt::Block(self.block(d)?)))
            };
            return Ok(Stmt::If(cond, yes, no));
        }
        if self.eat("for") {
            self.expect("(")?;
            let init = if self.peek() == ";" {
                None
            } else {
                Some(Box::new(self.simple(true)?))
            };
            self.expect(";")?;
            let cond = if self.peek() == ";" {
                None
            } else {
                Some(self.expr(0, 0)?)
            };
            self.expect(";")?;
            let update = if self.peek() == ")" {
                None
            } else {
                Some(Box::new(self.simple(false)?))
            };
            self.expect(")")?;
            return Ok(Stmt::Loop(
                LoopKind::For,
                init,
                cond,
                update,
                self.block(d)?,
            ));
        }
        if self.eat("while") {
            self.expect("(")?;
            let cond = self.expr(0, 0)?;
            self.expect(")")?;
            return Ok(Stmt::Loop(
                LoopKind::While,
                None,
                Some(cond),
                None,
                self.block(d)?,
            ));
        }
        let stmt = if self.eat("return") {
            Stmt::Return(self.expr(0, 0)?)
        } else if self.eat("break") {
            Stmt::Break
        } else if self.eat("continue") {
            Stmt::Continue
        } else {
            self.simple(true)?
        };
        self.expect(";")?;
        Ok(stmt)
    }
    fn expr(&mut self, min: u8, d: usize) -> Result<Expr> {
        depth(d)?;
        let t = self.take()?;
        let mut left = match t.as_str() {
            "(" => {
                let e = self.expr(0, d + 1)?;
                self.expect(")")?;
                e
            }
            "[" | "{" => Expr::List(
                t == "{",
                self.list(if t == "{" { "}" } else { "]" }, |p| p.expr(0, d + 1))?,
            ),
            "!" | "-" => Expr::Unary(t, Box::new(self.expr(7, d + 1)?)),
            "true" | "false" => Expr::Bool(t == "true"),
            "nil" => {
                self.expect("(")?;
                let ty = self.ty(d + 1)?;
                self.expect(")")?;
                Expr::Nil(ty)
            }
            _ if t.starts_with('"') => Expr::Text(t[1..].into()),
            _ if t.as_bytes()[0].is_ascii_digit() => {
                let number = t
                    .parse::<f64>()
                    .ok()
                    .filter(|n| n.is_finite())
                    .ok_or_else(|| format!("Invalid Cleg number {t}."))?;
                Expr::Num(number)
            }
            _ if t.starts_with(|c: char| c.is_ascii_alphabetic() || c == '_') => {
                if self.eat("(") {
                    Expr::Call(
                        t,
                        self.list(")", |s| {
                            if s.eat("#") {
                                Ok(Expr::Hole)
                            } else {
                                s.expr(0, d + 1)
                            }
                        })?,
                    )
                } else {
                    Expr::Name(t)
                }
            }
            _ => return Err(format!("Unexpected token '{t}' in Cleg expression.")),
        };
        let mut chain = d;
        loop {
            chain += 1;
            depth(chain)?;
            if self.eat("[") {
                left = Expr::Index(Box::new(left), Box::new(self.expr(0, d + 1)?));
                self.expect("]")?;
                continue;
            }
            let prec = match self.peek() {
                "||" => 1,
                "&&" => 2,
                "==" | "!=" => 3,
                "<" | ">" | "<=" | ">=" => 4,
                "+" | "-" => 5,
                "*" | "/" | "%" => 6,
                _ => break,
            };
            if prec < min {
                break;
            }
            let op = self.take()?;
            left = Expr::Binary(op, Box::new(left), Box::new(self.expr(prec + 1, d + 1)?))
        }
        Ok(left)
    }
}
