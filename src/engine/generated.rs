//! Adapt a sampled Cleg board to an ordinary game constructor. A recipe
//! produces a complete config. Only the config is needed for later replay.
use crate::{
    cleg::{self, Fonts, Output},
    graph::Graph,
    Result,
};
use serde::Deserialize;
use serde_json::{json, Map, Value};
use sha2::{Digest, Sha256};
use std::path::Path;

#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "lowercase", deny_unknown_fields)]
enum Recipe {
    Generated {
        game: String,
        board: Board,
        rules: Map<String, Value>,
    },
}
#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "lowercase", deny_unknown_fields)]
enum Board {
    Cleg {
        source: String,
        sampling: String,
        seed: Option<u32>,
    },
}

/// A validated board and the remaining recipe arguments. The selected game
/// interprets these and can append provenance for its random choices.
pub struct Generated {
    pub rules: Map<String, Value>,
    pub origin: Value,
    pub seed: u32,
}

impl Generated {
    pub fn flat(mut self, game: &str) -> (Value, Value) {
        self.rules.insert("game".into(), json!(game));
        (Value::Object(self.rules), self.origin)
    }
}

struct ProgramRecipe {
    game: String,
    program: cleg::Origin,
    rules: Map<String, Value>,
}

fn recipe(input: &Value) -> Result<ProgramRecipe> {
    let Recipe::Generated { game, board, rules } = serde_json::from_value(input.clone())
        .map_err(|e| format!("Invalid generation recipe: {e}"))?;
    let Board::Cleg {
        source,
        sampling,
        seed,
    } = board;
    if !matches!(
        (sampling.as_str(), seed),
        ("per-game", None) | ("fixed", Some(_))
    ) {
        return Err("Choose per-game sampling or a fixed Cleg seed.".into());
    }
    if ["board", "game", "cleg"]
        .iter()
        .any(|k| rules.contains_key(*k))
    {
        return Err("Generated rules cannot supply a second board or game.".into());
    }
    Ok(ProgramRecipe {
        game,
        program: cleg::Origin { source, seed },
        rules,
    })
}

pub fn describe(
    input: &Value,
    request: crate::ai::ModelRequest<'_>,
) -> Result<crate::ai::Contract> {
    let ProgramRecipe {
        game,
        program,
        rules,
    } = recipe(input)?;
    match game.as_str() {
        "go" => crate::go::Go::describe_program(Value::Object(rules), program, request),
        _ => Err(format!("No neural encoder for {game}.")),
    }
}

pub fn resolve(input: &Value, board_seed: u32, setup_seed: u32) -> Result<(Value, Value)> {
    let ProgramRecipe {
        game,
        program,
        mut rules,
    } = recipe(input)?;
    let seed = program.seed.unwrap_or(board_seed);
    let program = cleg::Origin {
        seed: Some(seed),
        ..program
    };
    let (graph, assets) = generate(&program)
        .map_err(|e| format!("Cleg seed {seed}, source {}: {e}", program.source))?;
    let origin = json!({"version":"cleg-v1","program":program,"assets":assets});
    rules.insert(
        "board".into(),
        json!({"vertices":graph.vertices, "edges":graph.edges}),
    );
    let setup = Generated {
        rules,
        origin,
        seed: setup_seed,
    };
    match game.as_str() {
        "go" => Ok(crate::go::generated(setup)),
        "quantum-go" => Ok(crate::quantum::generated(setup)),
        "dots" => crate::dots::generated(setup),
        "chess" => crate::chess::generated(setup),
        "amazons" => crate::amazons::generated(setup),
        _ => Err(format!("No Cleg construction for {game}.")),
    }
}

pub fn generate(program: &cleg::Origin) -> Result<(Graph, Value)> {
    let mut fonts = Fonts::default();
    let mut assets = json!({});
    loop {
        match cleg::compile(&program.source, program.seed, &mut fonts)? {
            Output::Graph(g) => return Ok((g, assets)),
            Output::Font(name) => {
                if !name.bytes().all(|c| c.is_ascii_alphanumeric() || c == b'-')
                    || assets.get(&name).is_some()
                {
                    return Err("Invalid Cleg font.".into());
                }
                let file = Path::new(env!("CARGO_MANIFEST_DIR"))
                    .join("public/fonts/cleg")
                    .join(format!("{name}.ttf"));
                let bytes = std::fs::read(file).map_err(|e| format!("Cannot load {name}: {e}"))?;
                assets[&name] = json!(format!("{:x}", Sha256::digest(&bytes)));
                fonts.register(name, bytes);
            }
        }
    }
}
