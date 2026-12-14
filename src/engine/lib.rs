//! Shared rules. Only the host boundary depends on Node or WebAssembly.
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
mod game;
#[path = "../games/go/mod.rs"]
mod go;
#[path = "../games/gomoku/mod.rs"]
mod gomoku;
mod graph;
#[path = "../games/hex/mod.rs"]
mod hex;
mod id;
mod moves;
#[path = "../games/othello/mod.rs"]
mod othello;
#[path = "../games/quantum-go/mod.rs"]
mod quantum;
mod runtime;
mod sampling;

use game::Info;
use id::Id;
use runtime::{store, Runtime, Session};
use serde_json::Value;

type Result<T> = std::result::Result<T, String>;

fn open(mut config: Value) -> Result<Box<dyn Runtime>> {
    match config["game"].as_str() {
        Some("quantum-go") => store(quantum::Quantum::new(config)?),
        Some("gomoku") => store(gomoku::Gomoku::new(&config)?),
        Some("hex") => store(hex::Hex::new(&config)?),
        Some("dots") => store(dots::Dots::new(config)?),
        Some("amazons") => store(amazons::Amazons::new(config)?),
        Some("checkers") => store(checkers::Checkers::new(config)?),
        Some("chess") => store(chess::Chess::new(config)?),
        Some("go") => store(go::Go::new(config["rules"].take())?),
        Some("othello") => store(othello::Othello::new(&config)?),
        _ => Err("Unknown game.".into()),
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
