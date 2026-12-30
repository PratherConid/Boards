//! The Cleg language and board compiler. Only the host's fonts persist across evaluations.
mod boards;
mod builtins;
mod eval;
mod fonts;
mod limits;
mod modifiers;
mod products;
mod selectors;
mod syntax;
mod value;

use self::boards::Board;
use crate::graph::{self, Graph, Vertex};
use crate::Result;
use eval::Evaluator;
pub use fonts::Fonts;
use limits::Context;
use selectors::{Kind, Selector};
use std::collections::{HashMap, HashSet};
use std::rc::Rc;
use syntax::{Program, Type};
use value::Value;

#[derive(Clone, PartialEq, serde::Serialize, serde::Deserialize)]
pub struct Origin {
    pub source: String,
    pub seed: Option<u32>,
}

pub fn program_identity(source: &str) -> Result<String> {
    syntax::identity(source)
}

/// Evaluate a string[] with no random stream or host resources. Its elements
/// are data. The caller decides whether they denote valid board descriptions.
#[cfg(all(feature = "training", not(target_arch = "wasm32")))]
pub(crate) fn string_list(source: &str) -> Result<Vec<String>> {
    let program = syntax::compile(source, Type::Text.array())?;
    let mut fonts = Fonts::default();
    let mut evaluator = Evaluator::new(&program, None, &mut fonts);
    let result = evaluator.run()?;
    let mut strings = Vec::new();
    for item in result.list() {
        // Array repetition can share a large string. Charge each exported copy.
        evaluator.cx.spend(item.text().len())?;
        strings.push(item.text().to_owned());
    }
    Ok(strings)
}

pub enum Output {
    Graph(Graph),
    Font(String),
}

/// Built-in opening boards use fixed, font-free Cleg programs.
pub fn preset(source: &str) -> Result<Graph> {
    match compile(source, Some(0), &mut Fonts::default())? {
        Output::Graph(board) => Ok(board),
        Output::Font(_) => Err("A built-in board cannot require a font.".into()),
    }
}

pub fn compile(source: &str, seed: Option<u32>, fonts: &mut Fonts) -> Result<Output> {
    let program = syntax::compile(source, Type::Board)?;
    fonts.missing = None;
    let b = match Evaluator::new(&program, seed, fonts).run() {
        Err(e) => return fonts.missing.take().map(Output::Font).ok_or(e),
        Ok(Value::Board(board)) => board,
        Ok(_) => unreachable!("checked board program"),
    };
    if b.len() == 0 {
        return Err("A board needs at least one vertex.".into());
    }
    let width = rectangular_width(&b.pos);
    let vertices = b
        .pos
        .iter()
        .enumerate()
        .map(|(i, p)| {
            let label = width.map_or_else(|| format!("V{}", i + 1), |w| graph::label(i % w, i / w));
            let position = if p.is_empty() {
                let a = i as f64 * std::f64::consts::TAU / b.len() as f64;
                vec![libm::cos(a), libm::sin(a)]
            } else {
                p.clone()
            };
            Vertex { label, position }
        })
        .collect();
    let graph = Graph::new(vertices, b.edges().collect())?;
    Ok(Output::Graph(graph))
}

fn rectangular_width(pos: &[Vec<f64>]) -> Option<usize> {
    let origin = pos.first()?;
    let y = origin.get(1)?;
    let w = pos.iter().take_while(|p| p.get(1) == Some(y)).count();
    (pos.len().is_multiple_of(w)
        && pos.iter().enumerate().all(|(i, p)| {
            p.len() >= 2
                && (p[0] - origin[0] - (i % w) as f64).abs() < 1e-8
                && (p[1] - y - (i / w) as f64).abs() < 1e-8
                && p[2..] == origin[2..]
        }))
    .then_some(w)
}

pub fn faces(board: Graph, source: &str, seed: u32) -> Result<Vec<Vec<usize>>> {
    let selector = selectors::parse(source)?;
    if !matches!(selector.kind, Kind::Quad | Kind::Simp(2)) {
        return Err("Enter a triangle or quad selector.".into());
    }
    let b = Board::from(board);
    selector.select(&mut Context::new(Some(seed)), &b)
}
