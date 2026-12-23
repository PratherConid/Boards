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
        let programs = input
            .remove("programs")
            .map(serde_json::from_value)
            .transpose()
            .map_err(|_| "Move programs must be an object of Datalog source strings.")?
            .unwrap_or_default();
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
        let spec: BoardRequest = serde_json::from_value(config)
            .map_err(|e| format!("Invalid Amazons configuration: {e}"))?;
        Self::from_options(spec, position, seed, programs)
    }

    pub(super) fn from_options(
        spec: BoardRequest,
        position: Option<String>,
        seed: Option<u32>,
        programs: std::collections::BTreeMap<String, String>,
    ) -> Result<Self> {
        let sources = Sources::new(programs, &["queen"])?;
        if matches!(
            spec.variant,
            Some(
                crate::chess::geometry::LayoutKind::Standard
                    | crate::chess::geometry::LayoutKind::Chess960
            )
        ) {
            return Err("Choose an Amazons board layout.".into());
        }
        let (layout, geo, graph) = spec.build(BoardLayout::Rectangular {
            dimensions: Grid::square(10),
        })?;
        let start = Opening::new(&geo, &graph, position, seed)?;
        let movement = Movement::compile(&geo, &graph, &sources)?;
        let mut info = Info::new(GameId::Amazons, "Amazons", graph);
        info.seats = vec!["White".into(), "Black".into()];
        info.colors = vec!["#f5f4ee".into(), "#262a33".into(), "#673e32".into()];
        info.features.preview = true;
        if let Some(marker) = geo.wraparound_marker() {
            info.title = "Cylinder Amazons".into();
            info.markers.push(marker);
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
