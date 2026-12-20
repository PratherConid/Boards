use super::{opening::Opening, *};
use crate::{
    chess::{
        geometry::{BoardLayout, BoardRequest},
        program::Sources,
    },
    graph::Grid,
};

impl Amazons {
    pub fn new(mut config: Value) -> Result<Self> {
        let input = config
            .as_object_mut()
            .ok_or("Invalid Amazons configuration.")?;
        input.remove("game");
        let sources = Sources::read(input.remove("programs"), &["queen"])?;
        let position = input
            .remove("position")
            .map(serde_json::from_value)
            .transpose()
            .map_err(|_| "Enter an Amazons position as text.")?;
        let seed = input
            .remove("seed")
            .map(serde_json::from_value)
            .transpose()
            .map_err(|_| "Invalid Amazons seed.")?;
        if !input.contains_key("variant") {
            input.insert("variant".into(), json!("rectangular"));
            input.entry("dimensions").or_insert(json!(Grid::square(10)));
        }
        let spec: BoardRequest = serde_json::from_value(config)
            .map_err(|e| format!("Invalid Amazons configuration: {e}"))?;
        if matches!(
            spec.layout,
            BoardLayout::Standard {} | BoardLayout::Chess960 {}
        ) {
            return Err("Choose an Amazons board layout.".into());
        }
        let (layout, geo, graph) = spec.build()?;
        let start = Opening::new(&geo, &graph, position, seed)?;
        let movement = Movement::compile(&geo, &graph, &sources)?;
        let mut info = Info::new("amazons", "Amazons", graph);
        info.seats = vec!["White".into(), "Black".into()];
        info.colors = vec!["#f5f4ee".into(), "#262a33".into(), "#673e32".into()];
        info.features.preview = true;
        if let Some(ends) = geo.wraparound_files() {
            info.title = "Cylinder Amazons".into();
            info.extra["markers"] =
                json!([{"vertices":ends, "color":2, "label":"Wraparound file"}]);
        }
        if sources.custom {
            info.title.push_str(" · Custom moves");
        }
        Ok(Self {
            info,
            layout,
            sources,
            start,
            movement,
        })
    }
}
