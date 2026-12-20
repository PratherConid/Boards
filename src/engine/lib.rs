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
mod game;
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

fn with_game<T: GameOperation>(mut config: Value, operation: T) -> Result<T::Output> {
    use game::GameId;
    let game = config["game"]
        .as_str()
        .and_then(|id| id.parse().ok())
        .ok_or("Unknown game.")?;
    match game {
        GameId::Amazons => operation.apply(amazons::Amazons::new(config)?),
        GameId::Checkers => operation.apply(checkers::Checkers::new(config)?),
        GameId::Chess => operation.apply(chess::Chess::new(config)?),
        GameId::Dots => operation.apply(dots::Dots::new(config)?),
        GameId::Go => operation.apply(go::Go::new(config["rules"].take())?),
        GameId::Gomoku => operation.apply(gomoku::Gomoku::new(&config)?),
        GameId::Hex => operation.apply(hex::Hex::new(&config)?),
        GameId::Othello => operation.apply(othello::Othello::new(&config)?),
        GameId::QuantumGo => operation.apply(quantum::Quantum::new(config)?),
    }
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
