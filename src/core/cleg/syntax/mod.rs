mod check;
mod lexer;
mod parser;
mod print;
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
            Array(t) if matches!(t.as_ref(), Function(..)) => return write!(f, "({t})[]"),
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
pub enum LoopKind {
    For,
    While,
}

pub enum Stmt {
    Declare(Type, String, Expr),
    Assign(String, Vec<Expr>, Expr),
    Eval(Expr),
    Block(Vec<Stmt>),
    If(Expr, Vec<Stmt>, Option<Box<Stmt>>),
    Loop(
        LoopKind,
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
    pub declaration: usize,
    pub params: Vec<(Type, String)>,
    pub result: Type,
    pub body: Vec<Stmt>,
}
pub struct Program {
    pub functions: BTreeMap<String, Function>,
    pub body: Vec<Stmt>,
    pub result: Expr,
}
/// Canonicalize the parsed program without drawing a seed or building a board.
pub(super) fn identity(source: &str) -> Result<String> {
    Ok(compile(source, Type::Board)?.to_string())
}

pub fn compile(source: &str, expected: Type) -> Result<Program> {
    limits::source_limit(source)?;
    let program = parser::parse(lexer::tokens(source)?)?;
    let actual = check::check(&program)?;
    if actual != expected {
        return Err(match expected {
            Type::Board => format!("A board description must produce an egr, got {actual}."),
            _ => format!("Expected a Cleg program producing {expected}, got {actual}."),
        });
    }
    Ok(program)
}
pub use signatures::builtin;
