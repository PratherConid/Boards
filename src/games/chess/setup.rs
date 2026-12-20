use super::{
    castling::Castling,
    geometry::{BoardLayout, BoardRequest, RecordedBoard},
    opening::{Generation, Opening},
    *,
};
use crate::graph::Graph;
use serde::{Deserialize, Serialize};

#[derive(Deserialize)]
struct Start {
    #[serde(flatten)]
    board: BoardRequest,
    fen: Option<String>,
    position: Option<String>,
    number: Option<usize>,
    seed: Option<u32>,
}

struct Setup {
    title: String,
    layout: BoardLayout,
    geo: Geometry,
    graph: Graph,
    patterns: Patterns,
    opening: Opening,
    adjudication: Adjudication,
    algebraic: bool,
}

impl Start {
    fn build(self, pieces: &Pieces, xiangqi: bool) -> Result<Setup> {
        let (layout, geo, graph) = self.board.build()?;
        let generation = match (xiangqi, self.seed) {
            (true, Some(_)) => return Err("The Xiangqi opening cannot be shuffled.".into()),
            (true, None) => Generation::Xiangqi,
            (false, seed) => Generation::Chess(seed),
        };
        if self.number.is_some() && !matches!(layout, BoardLayout::Chess960 {}) {
            return Err("Only Chess960 takes a position number.".into());
        }
        let algebraic = matches!(layout, BoardLayout::Standard {} | BoardLayout::Chess960 {});
        let (title, patterns, adjudication) = match &geo {
            Geometry::Rectangle(grid) | Geometry::Cylinder(grid) => {
                let cylinder = matches!(geo, Geometry::Cylinder(_));
                let title = match layout {
                    BoardLayout::Standard {} => "Chess".into(),
                    BoardLayout::Chess960 {} => "Chess960".into(),
                    _ => {
                        let name = if cylinder { "Cylinder Chess" } else { "Chess" };
                        format!("{name} · {}×{}", grid.width, grid.height)
                    }
                };
                let rules = if cylinder {
                    Adjudication::CYLINDER
                } else {
                    Adjudication::STANDARD
                };
                (title, Patterns::square(*grid), rules)
            }
            Geometry::Hexagon(hex) => (
                format!("Hexagonal Chess · {}", hex.radius() + 1),
                Patterns::glinski(hex),
                Adjudication::GLINSKI,
            ),
            Geometry::Graph => (
                "Graph Chess".into(),
                Patterns::graph(graph.len()),
                Adjudication::GRAPH,
            ),
        };
        let opening = match geo {
            Geometry::Rectangle(grid) | Geometry::Cylinder(grid) => {
                if self.position.is_some() {
                    return Err("Use FEN on a square grid.".into());
                }
                if matches!(layout, BoardLayout::Chess960 {}) {
                    if xiangqi || self.seed.is_some() {
                        return Err("Chess960 takes a position number or FEN.".into());
                    }
                    Opening::chess960(grid, self.fen, self.number, pieces)?
                } else {
                    let castling = if matches!(layout, BoardLayout::Standard {}) {
                        Castling::Standard
                    } else {
                        Castling::Disabled
                    };
                    Opening::grid(grid, &graph, castling, self.fen, generation, pieces)?
                }
            }
            _ => {
                if self.fen.is_some() {
                    return Err("Use a labeled position on this layout.".into());
                }
                Opening::labeled(&graph, &geo, self.position, generation, pieces)?
            }
        };
        Ok(Setup {
            title,
            layout,
            geo,
            graph,
            patterns,
            opening,
            adjudication,
            algebraic,
        })
    }
}

pub(super) struct RecordedOpening {
    layout: BoardLayout,
    text: String,
    palace_centers: Option<[String; 2]>,
    extension: String,
}

impl Chess {
    pub(super) fn record_setup(&self) -> impl Serialize + '_ {
        #[derive(Serialize)]
        #[serde(rename_all = "lowercase")]
        enum Text<'a> {
            Fen(&'a str),
            Position(&'a str),
        }

        #[derive(Serialize)]
        #[serde(rename_all = "camelCase")]
        struct Record<'a> {
            #[serde(flatten)]
            layout: RecordedBoard<'a>,
            #[serde(flatten)]
            start: Text<'a>,
            #[serde(skip_serializing_if = "Option::is_none")]
            palace_centers: &'a Option<[String; 2]>,
            #[serde(skip_serializing_if = "str::is_empty")]
            base_definitions: &'a str,
            #[serde(skip_serializing_if = "<[_]>::is_empty")]
            custom_pieces: &'a [pieces::CustomPiece],
            draw_limits: &'a DrawLimits,
            check_attack_on_king: bool,
        }
        Record {
            layout: self.opening.layout.record(&self.info.board),
            start: match self.geo {
                Geometry::Rectangle(_) | Geometry::Cylinder(_) => Text::Fen(&self.opening.text),
                _ => Text::Position(&self.opening.text),
            },
            palace_centers: &self.opening.palace_centers,
            base_definitions: &self.opening.extension,
            custom_pieces: &self.pieces.custom,
            draw_limits: &self.draw_limits,
            check_attack_on_king: self.check_attack_on_king,
        }
    }

    pub fn new(mut config: Value) -> Result<Self> {
        let input = config
            .as_object_mut()
            .ok_or("Invalid Chess configuration.")?;
        input.remove("game");
        let pieces = Pieces::read(input.remove("customPieces"))?;
        let xiangqi = match input.remove("opening") {
            None => false,
            Some(Value::String(name)) if name == "xiangqi" => true,
            _ => return Err("Unknown Chess opening.".into()),
        };
        let centers = input
            .remove("palaceCenters")
            .map(serde_json::from_value::<[String; 2]>)
            .transpose()
            .map_err(|_| "Provide two vertex labels for the palace centers.")?;
        let programs = program::Sources::chess(input.remove("baseDefinitions"))?;
        let custom = !pieces.custom.is_empty() || !programs.extension.is_empty();
        let draw_limits = DrawLimits::read(input.remove("drawLimits"))?;
        let check_attack_on_king = match input.remove("checkAttackOnKing") {
            None => true,
            Some(Value::Bool(value)) => value,
            _ => return Err("Check Attack on King must be a boolean.".into()),
        };
        input.entry("variant").or_insert(json!("standard"));
        let start: Start = serde_json::from_value(config)
            .map_err(|e| format!("Invalid Chess configuration: {e}"))?;
        let Setup {
            title,
            layout,
            geo,
            graph,
            mut patterns,
            mut opening,
            mut adjudication,
            algebraic,
        } = start.build(&pieces, xiangqi)?;
        let centers_were_set = centers.is_some();
        if let Some(centers) = centers {
            patterns.set_palaces(&graph, &centers)?;
        } else {
            patterns.palace_centers = opening.default_palaces(&graph)?;
        }
        let palace_centers = patterns
            .palace_centers
            .filter(|_| centers_were_set || xiangqi)
            .map(|ids| ids.map(|id| graph.name(id).to_owned()));
        let base = program::BaseDefinitions::compile(
            &geo,
            &graph,
            &patterns,
            &opening.castles,
            &programs,
            &pieces,
        )?;
        if xiangqi {
            let centers = patterns
                .palace_centers
                .ok_or("Xiangqi needs two palace centers.")?;
            opening.finish_xiangqi(&graph, centers, &base.advisor_sites()?);
        }
        base.validate_palaces(&graph, &opening.board, &pieces)?;
        let movement = Movement::compile(base, &opening.board, &programs, &pieces)?;
        if custom
            || opening
                .board
                .cells
                .iter()
                .any(|&piece| !pieces::orthodox(piece))
        {
            adjudication.custom_movement();
        }
        let mut info = Info::new("chess", "Chess", graph);
        info.title = if custom {
            format!("{title} · Custom moves")
        } else {
            title
        };
        info.seats = vec!["White".into(), "Black".into()];
        info.colors = vec!["#f5f4ee".into(), "#262a33".into(), "#2e6956".into()];
        info.palette = [
            ("queen", "Queen"),
            ("rook", "Rook"),
            ("bishop", "Bishop"),
            ("knight", "Knight"),
            ("claim-draw", "Claim draw"),
        ]
        .map(|(id, label)| (id.into(), label.into()))
        .into();
        info.features = Features {
            draw: true,
            notation: algebraic,
            ..Features::default()
        };
        info.extra = json!({
            "defaultPrograms": programs.record(),
            "pieceSymbols": pieces.symbols(),
            "settings": [
                {"label": "Check Attack on King or General", "value": if check_attack_on_king { "On" } else { "Off" }},
                draw_limits.setting()
            ]
        });
        if let Some(ends) = geo.wraparound_files() {
            info.extra["markers"] = json!([{"vertices":ends,"color":2,"label":"Wraparound file"}]);
        }
        if opening.board.cells.contains(&GENERAL) && opening.board.cells.contains(&-GENERAL) {
            info.seats[0] = "Red".into();
        }
        let mut game = Self {
            movement,
            pieces,
            info,
            start: opening.board,
            opening: RecordedOpening {
                layout,
                text: String::new(),
                palace_centers,
                extension: programs.extension,
            },
            castles: opening.castles,
            geo,
            patterns,
            check_attack_on_king,
            adjudication,
            draw_limits,
        };
        game.opening.text = opening.source.resolve(&mut game)?;
        Ok(game)
    }
}

/// Chess and Amazons share the same graph setup and opening seed convention.
#[cfg(all(feature = "training", not(target_arch = "wasm32")))]
pub(crate) fn sample_opening(
    rules: &mut serde_json::Map<String, Value>,
    origin: &mut Value,
    seed: u32,
) -> Result<()> {
    if rules.insert("variant".into(), json!("graph")).is_some() {
        return Err("Generated boards use the graph variant.".into());
    }
    match rules.remove("randomized") {
        None | Some(Value::Bool(false)) => Ok(()),
        Some(Value::Bool(true)) => {
            if rules.contains_key("seed") || rules.contains_key("position") {
                return Err("Choose a single opening generator.".into());
            }
            rules.insert("seed".into(), json!(seed));
            origin["openingSeed"] = json!(seed);
            Ok(())
        }
        _ => Err("Expected a boolean for randomized.".into()),
    }
}
