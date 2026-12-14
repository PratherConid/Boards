//! Board construction is independent of game sessions. A host can reuse the
//! same builder (and font data) across previews, imports and new games.
use crate::{
    cleg::{self, Output},
    graph::{Graph, Grid, Layout},
    Result,
};
use serde::Deserialize;
use serde_json::{json, Value};

#[cfg(not(target_arch = "wasm32"))]
use napi_derive::napi;
#[cfg(target_arch = "wasm32")]
use wasm_bindgen::prelude::wasm_bindgen;

#[derive(Deserialize)]
#[serde(tag = "op", rename_all = "camelCase")]
enum Request {
    Grid {
        grid: Grid,
        layout: Layout,
    },
    Cleg {
        source: String,
        seed: Option<u32>,
    },
    ClegFaces {
        board: Value,
        source: String,
        seed: u32,
    },
}

#[cfg_attr(target_arch = "wasm32", wasm_bindgen)]
#[cfg_attr(not(target_arch = "wasm32"), napi)]
#[derive(Default)]
pub struct BoardBuilder {
    fonts: cleg::Fonts,
}

impl BoardBuilder {
    fn execute(&mut self, input: &str) -> Result<Value> {
        let request =
            serde_json::from_str(input).map_err(|e| format!("Invalid board request. {e}"))?;
        Ok(match request {
            Request::Grid { grid, layout } => json!(grid.build(layout)?),
            Request::Cleg { source, seed } => {
                match cleg::compile(&source, seed, &mut self.fonts)? {
                    Output::Graph(g) => json!({"vertices":g.vertices,"edges":g.edges}),
                    Output::Font(name) => json!({"font":name}),
                }
            }
            Request::ClegFaces {
                board,
                source,
                seed,
            } => json!(cleg::faces(Graph::parse(board)?, &source, seed)?),
        })
    }
}

#[cfg_attr(target_arch = "wasm32", wasm_bindgen)]
#[cfg_attr(not(target_arch = "wasm32"), napi)]
impl BoardBuilder {
    #[cfg_attr(target_arch = "wasm32", wasm_bindgen(constructor))]
    #[cfg_attr(not(target_arch = "wasm32"), napi(constructor))]
    pub fn new() -> Self {
        Self::default()
    }

    #[cfg_attr(target_arch = "wasm32", wasm_bindgen(js_name=registerFont))]
    #[cfg_attr(not(target_arch = "wasm32"), napi)]
    pub fn register_font(&mut self, name: String, bytes: &[u8]) {
        self.fonts.register(name, bytes.to_vec());
    }

    #[cfg_attr(not(target_arch = "wasm32"), napi)]
    pub fn request(&mut self, input: String) -> String {
        serde_json::to_string(&self.execute(&input)).expect("serializable board reply")
    }
}
