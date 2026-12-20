use crate::{game_views::GameId, graph::Graph, moves::MoveOption, Id};
use serde::Serialize;

#[derive(Serialize, Default)]
#[cfg_attr(feature = "view-types", derive(ts_rs::TS))]
pub struct Features {
    pub preview: bool,
    pub notation: bool,
    pub retained: bool,
    pub draw: bool,
}

#[derive(Serialize)]
#[cfg_attr(feature = "view-types", derive(ts_rs::TS))]
pub struct Setting {
    label: &'static str,
    value: String,
}
impl Setting {
    pub fn new(label: &'static str, value: impl Into<String>) -> Self {
        Self {
            label,
            value: value.into(),
        }
    }
}

#[derive(Serialize)]
#[cfg_attr(feature = "view-types", derive(ts_rs::TS))]
pub struct VertexMarker {
    #[cfg_attr(feature = "view-types", ts(as = "Vec<usize>"))]
    pub vertices: Vec<Id>,
    pub color: usize,
    pub label: String,
}

/// Shared setup information is sent once, independently of position views.
#[derive(Serialize)]
#[cfg_attr(feature = "view-types", derive(ts_rs::TS))]
pub struct Info {
    #[cfg_attr(feature = "view-types", ts(type = "BoardView[\"game\"]"))]
    pub id: GameId,
    pub title: String,
    pub version: usize,
    #[cfg_attr(feature = "view-types", ts(type = "BoardGraph"))]
    pub board: Graph,
    pub seats: Vec<String>,
    pub colors: Vec<String>,
    pub palette: Vec<MoveOption>,
    pub features: Features,
    pub markers: Vec<VertexMarker>,
    pub settings: Vec<Setting>,
}
impl Info {
    pub fn new(id: GameId, title: &'static str, board: Graph) -> Self {
        Self {
            id,
            title: title.into(),
            board,
            version: 1,
            seats: vec!["Black".into(), "White".into()],
            colors: vec!["#26302c".into(), "#fff8e4".into()],
            palette: vec![],
            features: Features::default(),
            markers: vec![],
            settings: vec![],
        }
    }
    pub fn action(&self, id: &str) -> Option<usize> {
        self.palette
            .iter()
            .position(|option| option.id == id)
            .map(|i| i + self.board.len())
    }
    pub fn finish(&self) -> usize {
        self.board.len() + self.palette.len()
    }
}
