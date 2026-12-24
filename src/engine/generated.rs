//! Board construction for self-play. The source owns its program or graph,
//! and a resolved game always stores the concrete graph.
mod template;
pub(crate) use template::{fields, Fields, Template};

use crate::{
    ai::generation::{Draw, Generator, Resolve},
    cleg::{self, Fonts, Output},
    graph::Graph,
    Result,
};
use serde::Deserialize;
use serde_json::Value;
use std::path::Path;

pub fn grid_only(board: Option<&Board>) -> Result<()> {
    if board.is_some() {
        return Err("This game does not accept a graph board.".into());
    }
    Ok(())
}

pub fn square(size: &Generator<u64>, min: u64) -> Result<()> {
    let (low, high) = size.bounds();
    if low < min {
        return Err(format!("Board size must be at least {min}."));
    }
    high.checked_mul(high)
        .and_then(|n| usize::try_from(n).ok())
        .ok_or("Board dimensions overflow the vertex count.")?;
    Ok(())
}

/// A choice of rectangles may correlate the two axes. Inside one
/// alternative the axes draw independently, so both maxima are reachable.
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Dimensions {
    pub width: Generator<u64>,
    pub height: Generator<u64>,
}

impl Dimensions {
    pub fn check(&self, min_width: u64, min_height: u64) -> Result<()> {
        let (w, max_width) = self.width.bounds();
        let (h, max_height) = self.height.bounds();
        if w < min_width || h < min_height {
            return Err(format!(
                "Width must be at least {min_width} and height at least {min_height}."
            ));
        }
        max_width
            .checked_mul(max_height)
            .and_then(|n| usize::try_from(n).ok())
            .ok_or("Board dimensions overflow the vertex count.")?;
        Ok(())
    }
}

impl Resolve for Dimensions {
    type Output = crate::graph::Grid;
    type Range = std::convert::Infallible;

    fn resolve(&self, draw: &mut Draw<'_>) -> Self::Output {
        crate::graph::Grid {
            width: draw.field("width", &self.width) as usize,
            height: draw.field("height", &self.height) as usize,
        }
    }
}

#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "lowercase", deny_unknown_fields)]
enum BoardSpec {
    Cleg {
        source: String,
        sampling: String,
        seed: Option<u32>,
    },
    Graph {
        graph: Graph,
    },
}

#[derive(Deserialize)]
#[serde(try_from = "BoardSpec")]
pub enum Board {
    Cleg(ClegBoard),
    Graph(Graph),
}

/// A board generator whose every draw has a program and a concrete seed.
pub struct ClegBoard {
    pub program: cleg::Origin,
    pub identity: String,
}

impl TryFrom<BoardSpec> for Board {
    type Error = String;

    fn try_from(value: BoardSpec) -> Result<Self> {
        match value {
            BoardSpec::Cleg {
                source,
                sampling,
                seed,
            } => {
                if !matches!(
                    (sampling.as_str(), seed),
                    ("per-game", None) | ("fixed", Some(_))
                ) {
                    return Err("Choose per-game sampling or a fixed Cleg seed.".into());
                }
                Ok(Self::Cleg(ClegBoard {
                    identity: cleg::program_identity(&source)?,
                    program: cleg::Origin { source, seed },
                }))
            }
            BoardSpec::Graph { graph } => Ok(Self::Graph(graph)),
        }
    }
}

/// A generator draws a concrete request. Its game constructor runs on the
/// worker, so thread-local rule state never crosses a worker boundary.
pub trait Generate: Sized + Send + Sync {
    type Game: crate::ai::Evaluate;
    type Config: Clone + Send + Sync;

    fn read(value: Value) -> Result<Self>;
    fn draw(&self, seeds: [u32; 2], draw: &mut Draw<'_>) -> Result<(Self::Config, Option<Origin>)>;
    fn build(config: Self::Config) -> Result<Self::Game>;
}

/// Replay stores the resolved game. The optional source audit also needs
/// the actual program, its inputs, and any game-specific opening choices.
#[derive(Clone, PartialEq, serde::Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Origin {
    pub program: cleg::Origin,
    pub assets: Vec<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub selector: Option<cleg::Origin>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub opening_seed: Option<u32>,
}

impl Board {
    pub fn draw(&self, board_seed: u32) -> Result<(Graph, Option<Origin>)> {
        match self {
            Self::Graph(graph) => Ok((graph.clone(), None)),
            Self::Cleg(board) => board
                .draw(board_seed)
                .map(|(graph, origin)| (graph, Some(origin))),
        }
    }
}

impl ClegBoard {
    pub fn draw(&self, board_seed: u32) -> Result<(Graph, Origin)> {
        let seed = self.program.seed.unwrap_or(board_seed);
        let program = cleg::Origin {
            source: self.program.source.clone(),
            seed: Some(seed),
        };
        let (graph, assets) = generate(&program)
            .map_err(|e| format!("Cleg seed {seed}, source {}: {e}", program.source))?;
        Ok((
            graph,
            Origin {
                program,
                assets,
                selector: None,
                opening_seed: None,
            },
        ))
    }
}

pub fn generate(program: &cleg::Origin) -> Result<(Graph, Vec<String>)> {
    let mut fonts = Fonts::default();
    let mut assets = vec![];
    loop {
        match cleg::compile(&program.source, program.seed, &mut fonts)? {
            Output::Graph(g) => return Ok((g, assets)),
            Output::Font(name) => {
                if !name.bytes().all(|c| c.is_ascii_alphanumeric() || c == b'-')
                    || assets.contains(&name)
                {
                    return Err("Invalid Cleg font.".into());
                }
                let file = Path::new(env!("CARGO_MANIFEST_DIR"))
                    .join("public/fonts/cleg")
                    .join(format!("{name}.ttf"));
                let bytes = std::fs::read(file).map_err(|e| format!("Cannot load {name}: {e}"))?;
                assets.push(name.clone());
                fonts.register(name, bytes);
            }
        }
    }
}
