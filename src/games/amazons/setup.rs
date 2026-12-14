use super::{opening::Opening, *};
use crate::{
    chess::{
        geometry::{Geometry, Hexagon},
        program::Sources,
    },
    graph::{Graph, Grid},
};
use serde::{Deserialize, Serialize};

#[derive(Deserialize, Serialize)]
#[serde(tag = "variant", rename_all = "lowercase", deny_unknown_fields)]
enum BoardSpec {
    Rectangular { dimensions: Grid },
    Cylinder { dimensions: Grid },
    Hexagonal { size: usize },
    Graph { board: Value },
}

impl BoardSpec {
    fn build(self) -> Result<(Geometry, Graph)> {
        match self {
            Self::Rectangular { dimensions } => Geometry::grid(dimensions, false),
            Self::Cylinder { dimensions } => Geometry::grid(dimensions, true),
            Self::Hexagonal { size } => Geometry::hexagonal(Hexagon::from_size(size)?),
            Self::Graph { board } => Ok((Geometry::Graph, Graph::parse(board)?)),
        }
    }
}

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
        let spec: BoardSpec = serde_json::from_value(config)
            .map_err(|e| format!("Invalid Amazons configuration: {e}"))?;
        let mut resolved = json!(spec);
        let (geo, graph) = spec.build()?;
        let start = Opening::new(&geo, &graph, position, seed)?;
        let movement = Movement::compile(&geo, &graph, &sources)?;
        if matches!(geo, Geometry::Graph) {
            resolved["board"] = json!({"vertices":graph.vertices, "edges":graph.edges});
        }
        resolved["game"] = json!("amazons");
        resolved["position"] = json!(start.text(&graph));
        resolved["programs"] = sources.record();
        let mut info = Info::new("amazons", "Amazons", graph);
        info.seats = vec!["White".into(), "Black".into()];
        info.colors = vec!["#f5f4ee".into(), "#262a33".into(), "#673e32".into()];
        info.features.preview = true;
        info.extra = json!({"resolved":resolved});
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
            start,
            movement,
        })
    }
}
