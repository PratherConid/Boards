mod check;
mod lexer;
mod parser;
mod signatures;

use super::*;
use std::collections::{BTreeMap, HashMap};

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Type {
    Number,
    Text,
    Bool,
    Board,
    Edge,
    Simp,
    Quad,
    Selector,
    Modifier,
    Form,
    Replacement,
    Product,
    Array(Box<Type>),
    Set(Box<Type>),
    Function(Vec<Type>, Box<Type>),
}
impl Type {
    pub fn array(self) -> Self {
        Self::Array(Box::new(self))
    }
    pub fn set(self) -> Result<Self> {
        if matches!(
            self,
            Self::Number | Self::Text | Self::Bool | Self::Edge | Self::Simp | Self::Quad
        ) {
            Ok(Self::Set(Box::new(self)))
        } else {
            Err(format!("Unsupported set element type {self}."))
        }
    }
    fn named(name: &str) -> Option<Self> {
        use Type::*;
        Some(match name {
            "number" => Number,
            "string" => Text,
            "bool" => Bool,
            "egr" => Board,
            "edge" => Edge,
            "tri" | "simp" => Simp,
            "quad" => Quad,
            "sel" => Selector,
            "mod" => Modifier,
            "formsel" => Form,
            "lrs" => Replacement,
            "psel" => Product,
            _ => return None,
        })
    }
}
impl std::fmt::Display for Type {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        use Type::*;
        f.write_str(match self {
            Number => "number",
            Text => "string",
            Bool => "bool",
            Board => "egr",
            Edge => "edge",
            Simp => "simp",
            Quad => "quad",
            Selector => "sel",
            Modifier => "mod",
            Form => "formsel",
            Replacement => "lrs",
            Product => "psel",
            Array(t) => return write!(f, "{t}[]"),
            Set(t) => return write!(f, "{t}{{}}"),
            Function(args, result) => return write!(f, "({}) -> {result}", types(args)),
        })
    }
}
fn types(ts: &[Type]) -> String {
    ts.iter()
        .map(Type::to_string)
        .collect::<Vec<_>>()
        .join(", ")
}
pub enum Expr {
    Num(f64),
    Text(String),
    Bool(bool),
    Name(String),
    Nil(Type),
    List(bool, Vec<Expr>),
    Hole,
    Index(Box<Expr>, Box<Expr>),
    Unary(String, Box<Expr>),
    Binary(String, Box<Expr>, Box<Expr>),
    Call(String, Vec<Expr>),
}
pub enum Stmt {
    Declare(Type, String, Expr),
    Assign(String, Vec<Expr>, Expr),
    Eval(Expr),
    Block(Vec<Stmt>),
    If(Expr, Vec<Stmt>, Vec<Stmt>),
    Loop(
        Option<Box<Stmt>>,
        Option<Expr>,
        Option<Box<Stmt>>,
        Vec<Stmt>,
    ),
    Break,
    Continue,
    Return(Expr),
}
pub struct Function {
    pub params: Vec<(Type, String)>,
    pub result: Type,
    pub body: Vec<Stmt>,
}
pub struct Program {
    pub functions: BTreeMap<String, Function>,
    pub body: Vec<Stmt>,
}
/// Keep token boundaries and decoded literals, ignoring whitespace and comments.
/// Matching an already resolved board never runs the generator.
pub(super) fn identity(source: &str) -> Result<Vec<String>> {
    limits::source_limit(source)?;
    let mut tokens = lexer::tokens(source)?;
    tokens.pop(); // End of input.
    if tokens.is_empty() {
        return Err("Empty Cleg program.".into());
    }
    Ok(tokens.into_iter().map(|token| token.text).collect())
}

pub fn compile(source: &str) -> Result<Program> {
    let program = parser::parse(lexer::tokens(source)?)?;
    check::check(&program)?;
    Ok(program)
}
pub use signatures::builtin;
