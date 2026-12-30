//! Shared rules. Only the host boundary depends on Node or WebAssembly.
#[path = "../ai/mod.rs"]
mod ai;
#[cfg(all(feature = "training", not(target_arch = "wasm32")))]
pub use ai::runner::run as run_ai;
#[path = "../games/amazons/mod.rs"]
mod amazons;
#[path = "../games/checkers/mod.rs"]
mod checkers;
#[path = "../games/chess/mod.rs"]
mod chess;
#[path = "../core/cleg/mod.rs"]
mod cleg;
mod construction;
#[path = "../core/datalog/mod.rs"]
mod datalog;
#[path = "../games/dots/mod.rs"]
mod dots;
mod event;
mod frontier;
mod game;
#[cfg(all(feature = "training", not(target_arch = "wasm32")))]
#[path = "../games/generator.rs"]
mod game_generator;
#[path = "../games/model.rs"]
mod game_model;
#[path = "../games/views.rs"]
mod game_views;
#[cfg(all(feature = "training", not(target_arch = "wasm32")))]
mod generated;
#[path = "../games/go/mod.rs"]
mod go;
#[path = "../games/gomoku/mod.rs"]
mod gomoku;
mod graph;
#[path = "../games/hex/mod.rs"]
mod hex;
mod id;
mod info;
mod moves;
#[path = "../games/othello/mod.rs"]
mod othello;
#[cfg(not(target_arch = "wasm32"))]
pub mod predictor;
#[path = "../games/quantum-go/mod.rs"]
mod quantum;
mod runtime;
mod sampling;
mod status;
mod view;

#[cfg(feature = "view-types")]
mod view_types;
#[cfg(feature = "view-types")]
pub use view_types::view_types;

use game::Info;
use id::Id;
use runtime::Session;
use serde_json::Value;

type Result<T> = std::result::Result<T, String>;

/// Dispatch once per game, whether a host wants a long-lived runtime
/// or a native self-play worker wants direct access to typed positions.
trait GameOperation {
    type Output;
    fn apply<G: ai::Evaluate + 'static>(self, game: G) -> Result<Self::Output>;
}

/// Some operations need only the type, e.g. resolving AI preferences before
/// a random board exists. Keep the game-to-type mapping in one place.
trait GameKindOperation {
    type Output;
    fn apply<G: ai::Evaluate>(self, build: fn(Value) -> Result<G>) -> Result<Self::Output>;
}

fn with_game_kind<T: GameKindOperation>(id: &str, operation: T) -> Result<T::Output> {
    use game::GameId;
    let game = id.parse().map_err(|_| "Unknown game.")?;
    match game {
        GameId::Amazons => operation.apply(amazons::Amazons::new),
        GameId::Checkers => operation.apply(checkers::Checkers::new),
        GameId::Chess => operation.apply(chess::Chess::new),
        GameId::Dots => operation.apply(dots::Dots::new),
        GameId::Go => operation.apply(|mut c| go::Go::new(c["rules"].take())),
        GameId::Gomoku => operation.apply(|c| gomoku::Gomoku::new(&c)),
        GameId::Hex => operation.apply(|c| hex::Hex::new(&c)),
        GameId::Othello => operation.apply(|c| othello::Othello::new(&c)),
        GameId::QuantumGo => operation.apply(quantum::Quantum::new),
    }
}

fn with_game<T: GameOperation>(config: Value, operation: T) -> Result<T::Output> {
    struct Construct<T>(Value, T);
    impl<T: GameOperation> GameKindOperation for Construct<T> {
        type Output = T::Output;
        fn apply<G: ai::Evaluate>(self, build: fn(Value) -> Result<G>) -> Result<Self::Output> {
            self.1.apply(build(self.0)?)
        }
    }
    let id = config["game"].as_str().ok_or("Unknown game.")?.to_owned();
    with_game_kind(&id, Construct(config, operation))
}

#[cfg(not(target_arch = "wasm32"))]
use napi_derive::napi;
#[cfg(target_arch = "wasm32")]
use wasm_bindgen::prelude::wasm_bindgen;

#[cfg_attr(target_arch = "wasm32", wasm_bindgen)]
#[cfg_attr(not(target_arch = "wasm32"), napi)]
#[derive(Default)]
pub struct Engine {
    session: Session,
}

#[cfg_attr(target_arch = "wasm32", wasm_bindgen)]
#[cfg_attr(not(target_arch = "wasm32"), napi)]
impl Engine {
    #[cfg_attr(target_arch = "wasm32", wasm_bindgen(constructor))]
    #[cfg_attr(not(target_arch = "wasm32"), napi(constructor))]
    pub fn new() -> Self {
        Self::default()
    }

    #[cfg_attr(not(target_arch = "wasm32"), napi)]
    pub fn request(&mut self, input: String) -> String {
        serde_json::to_string(&self.session.execute(&input)).expect("serializable engine reply")
    }
}

#[cfg_attr(target_arch = "wasm32", wasm_bindgen(js_name=readModel))]
#[cfg_attr(not(target_arch = "wasm32"), napi(js_name = "readModel"))]
pub fn read_model(bytes: &[u8]) -> String {
    serde_json::to_string(&ai::onnx::read(bytes)).expect("serializable model metadata")
}

#[cfg_attr(target_arch = "wasm32", wasm_bindgen(js_name=goScoring))]
#[cfg_attr(not(target_arch = "wasm32"), napi(js_name = "goScoring"))]
pub fn go_scoring(input: String) -> String {
    let result = serde_json::from_str::<go::GoScoringRequest>(&input)
        .map_err(|e| e.to_string())
        .and_then(go::GoScoringRequest::generate);
    serde_json::to_string(&result).expect("serializable scoring table")
}
