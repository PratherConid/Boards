//! Canonical Cleg for saved model definitions. Parentheses follow the
//! expression tree. Whitespace and the original spelling of literals drop out.
use super::{Expr, LoopKind, Program, Stmt};
use std::fmt::{self, Display, Formatter};

impl Display for Program {
    fn fmt(&self, f: &mut Formatter<'_>) -> fmt::Result {
        let mut functions: Vec<_> = self.functions.iter().collect();
        functions.sort_by_key(|(_, def)| def.declaration);
        for (name, def) in functions {
            write!(f, "{} {name}(", def.result)?;
            for (i, (ty, param)) in def.params.iter().enumerate() {
                if i != 0 {
                    f.write_str(", ")?;
                }
                write!(f, "{ty} {param}")?;
            }
            f.write_str(") ")?;
            block(f, &def.body)?;
            f.write_str("\n")?;
        }
        for (i, stmt) in self.body.iter().enumerate() {
            if i != 0 {
                f.write_str("\n")?;
            }
            write!(f, "{stmt}")?;
        }
        Ok(())
    }
}

fn block(f: &mut Formatter<'_>, body: &[Stmt]) -> fmt::Result {
    f.write_str("{")?;
    for stmt in body {
        write!(f, " {stmt}")?;
    }
    f.write_str(" }")
}

impl Stmt {
    fn clause(&self, f: &mut Formatter<'_>) -> fmt::Result {
        match self {
            Self::Declare(t, name, expr) => write!(f, "{t} {name} = {expr}"),
            Self::Assign(name, indices, expr) => {
                f.write_str(name)?;
                for index in indices {
                    write!(f, "[{index}]")?;
                }
                write!(f, " = {expr}")
            }
            Self::Eval(e) => write!(f, "{e}"),
            _ => unreachable!("Only a simple statement can occur in a for clause"),
        }
    }
}

impl Display for Stmt {
    fn fmt(&self, f: &mut Formatter<'_>) -> fmt::Result {
        match self {
            Self::Block(body) => block(f, body),
            Self::If(cond, yes, no) => {
                write!(f, "if ({cond}) ")?;
                block(f, yes)?;
                if let Some(otherwise) = no {
                    write!(f, " else {otherwise}")?;
                }
                Ok(())
            }
            Self::Loop(kind, init, cond, step, body) => {
                match kind {
                    LoopKind::While => f.write_str("while (")?,
                    LoopKind::For => {
                        f.write_str("for (")?;
                        if let Some(stmt) = init {
                            stmt.clause(f)?;
                        }
                        f.write_str("; ")?;
                    }
                }
                if let Some(c) = cond {
                    write!(f, "{c}")?;
                }
                if matches!(kind, LoopKind::For) {
                    f.write_str("; ")?;
                    if let Some(stmt) = step {
                        stmt.clause(f)?;
                    }
                }
                f.write_str(") ")?;
                block(f, body)
            }
            Self::Return(e) => write!(f, "return {e};"),
            Self::Break => f.write_str("break;"),
            Self::Continue => f.write_str("continue;"),
            Self::Declare(..) | Self::Assign(..) | Self::Eval(_) => {
                self.clause(f)?;
                f.write_str(";")
            }
        }
    }
}

fn list(f: &mut Formatter<'_>, items: &[Expr], open: &str, close: &str) -> fmt::Result {
    f.write_str(open)?;
    for (i, expr) in items.iter().enumerate() {
        if i != 0 {
            f.write_str(", ")?;
        }
        write!(f, "{expr}")?;
    }
    f.write_str(close)
}

impl Display for Expr {
    fn fmt(&self, f: &mut Formatter<'_>) -> fmt::Result {
        match self {
            Self::Num(n) => write!(f, "{n}"),
            Self::Bool(b) => write!(f, "{b}"),
            Self::Text(s) => write!(
                f,
                "\"{}\"",
                s.replace('\\', "\\\\")
                    .replace('"', "\\\"")
                    .replace('\t', "\\t")
                    .replace('\n', "\\n")
            ),
            Self::Name(n) => f.write_str(n),
            Self::Nil(t) => write!(f, "nil({t})"),
            Self::List(true, items) => list(f, items, "{", "}"),
            Self::List(false, items) => list(f, items, "[", "]"),
            Self::Hole => f.write_str("#"),
            Self::Index(base, index) => write!(f, "{base}[{index}]"),
            Self::Unary(op, expr) => write!(f, "({op}{expr})"),
            Self::Binary(op, left, right) => write!(f, "({left} {op} {right})"),
            Self::Call(name, args) => {
                f.write_str(name)?;
                list(f, args, "(", ")")
            }
        }
    }
}

#[test]
fn overflowing_literals_cannot_alias_an_identifier() {
    let source = |x: &str| format!("number inf = 3; rectB(min({x}, 4), 3);");
    assert!(super::identity(&source("inf")).is_ok());
    assert!(super::identity(&source(&"9".repeat(309))).is_err());
}

#[test]
fn canonical_program_preserves_the_parse_and_declaration_order() {
    let source = r#"
        number z(number x) {
            if(x<1) {return 2;} else if(x==1) {return 3;} else {}
            for(number i=0; i<2; i=i+1) { x=x+1; }
            while(x<3) { x=x+1; }
            return x;
        }
        number a() { return 3; }
        number[] dims = [a(), (1.0 + 2) * 3];
        dims[0]=z(dims[0]);
        rectB(dims[0], dims[1]);
    "#;
    let text = super::identity(source).unwrap();
    assert!(text.starts_with("number z("));
    assert!(text.contains("((1 + 2) * 3)"));
    assert_eq!(super::identity(&text).unwrap(), text);
}
