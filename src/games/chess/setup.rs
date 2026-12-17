use super::{castling::Castling, geometry::Hexagon, opening::Opening, *};
use crate::graph::{Graph, Grid};
use serde::{Deserialize, Serialize};

/// The only place a preset chooses a combination of board, moves and rules.
#[derive(Deserialize, Serialize)]
#[serde(tag = "variant", rename_all = "lowercase", deny_unknown_fields)]
enum Preset {
    Standard {
        fen: Option<String>,
        seed: Option<u32>,
    },
    Chess960 {
        number: Option<usize>,
        fen: Option<String>,
    },
    Rectangular {
        dimensions: Grid,
        fen: Option<String>,
        seed: Option<u32>,
    },
    Cylinder {
        dimensions: Grid,
        fen: Option<String>,
        seed: Option<u32>,
    },
    Graph {
        board: Value,
        position: Option<String>,
        seed: Option<u32>,
    },
    Hexagonal {
        size: usize,
        position: Option<String>,
        seed: Option<u32>,
    },
}

struct Setup {
    title: String,
    geo: Geometry,
    graph: Graph,
    patterns: Patterns,
    opening: Opening,
    adjudication: Adjudication,
    algebraic: bool,
}

impl Setup {
    fn grid(
        grid: Grid,
        cylinder: bool,
        title: String,
        opening: impl FnOnce(&Graph) -> Result<Opening>,
        algebraic: bool,
    ) -> Result<Self> {
        let (geo, graph) = Geometry::grid(grid, cylinder)?;
        Ok(Self {
            title,
            geo,
            opening: opening(&graph)?,
            graph,
            algebraic,
            patterns: Patterns::square(grid),
            adjudication: if cylinder {
                Adjudication::CYLINDER
            } else {
                Adjudication::STANDARD
            },
        })
    }
}

impl Preset {
    fn build(self, pieces: &Pieces, xiangqi: bool) -> Result<Setup> {
        let generation = |seed| match (xiangqi, seed) {
            (true, Some(_)) => Err("The Xiangqi opening cannot be shuffled."),
            (true, None) => Ok(opening::Generation::Xiangqi),
            (false, seed) => Ok(opening::Generation::Chess(seed)),
        };
        let standard = Grid::square(8);
        let cylinder = matches!(self, Self::Cylinder { .. });
        match self {
            Self::Standard { fen, seed } => Setup::grid(
                standard,
                false,
                "Chess".into(),
                |graph| {
                    Opening::grid(
                        standard,
                        graph,
                        Castling::Standard,
                        fen,
                        generation(seed)?,
                        pieces,
                    )
                },
                true,
            ),
            Self::Chess960 { .. } if xiangqi => {
                Err("Chess960 cannot use a Xiangqi opening.".into())
            }
            Self::Chess960 { number, fen } => Setup::grid(
                standard,
                false,
                "Chess960".into(),
                |_| Opening::chess960(standard, fen, number, pieces),
                true,
            ),
            Self::Rectangular {
                dimensions,
                fen,
                seed,
            }
            | Self::Cylinder {
                dimensions,
                fen,
                seed,
            } => {
                let grid = dimensions;
                let name = if cylinder { "Cylinder Chess" } else { "Chess" };
                let title = format!("{name} · {}×{}", grid.width, grid.height);
                Setup::grid(
                    grid,
                    cylinder,
                    title,
                    |graph| {
                        Opening::grid(
                            grid,
                            graph,
                            Castling::Disabled,
                            fen,
                            generation(seed)?,
                            pieces,
                        )
                    },
                    false,
                )
            }
            Self::Hexagonal {
                size,
                position,
                seed,
            } => {
                let hex = Hexagon::from_size(size)?;
                let patterns = Patterns::glinski(&hex);
                let (geo, graph) = Geometry::hexagonal(hex)?;
                let opening = Opening::labeled(&graph, &geo, position, generation(seed)?, pieces)?;
                Ok(Setup {
                    title: format!("Hexagonal Chess · {size}"),
                    geo,
                    graph,
                    patterns,
                    opening,
                    adjudication: Adjudication::GLINSKI,
                    algebraic: false,
                })
            }
            Self::Graph {
                board,
                position,
                seed,
            } => {
                let graph = Graph::parse(board)?;
                let geo = Geometry::Graph;
                let patterns = Patterns::graph(graph.len());
                let opening = Opening::labeled(&graph, &geo, position, generation(seed)?, pieces)?;
                Ok(Setup {
                    title: "Graph Chess".into(),
                    geo,
                    graph,
                    patterns,
                    opening,
                    adjudication: Adjudication::GRAPH,
                    algebraic: false,
                })
            }
        }
    }
}

impl Chess {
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
        let preset: Preset = serde_json::from_value(config)
            .map_err(|e| format!("Invalid Chess configuration: {e}"))?;
        let mut resolved = json!(preset);
        let Setup {
            title,
            geo,
            graph,
            mut patterns,
            mut opening,
            mut adjudication,
            algebraic,
        } = preset.build(&pieces, xiangqi)?;
        // Save the actual armies so replay never has to repeat a shuffle.
        let record = resolved.as_object_mut().unwrap();
        let centers_were_set = centers.is_some();
        if let Some(centers) = centers {
            patterns.set_palaces(&graph, &centers)?;
        } else {
            patterns.palace_centers = opening.default_palaces(&graph)?;
        }
        if let Some(centers) = patterns.palace_centers {
            if centers_were_set || xiangqi {
                record.insert(
                    "palaceCenters".into(),
                    json!(centers.map(|id| graph.name(id))),
                );
            }
        }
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
        if !pieces.custom.is_empty() {
            record.insert("customPieces".into(), json!(pieces.custom));
        }
        if !programs.extension.is_empty() {
            record.insert("baseDefinitions".into(), json!(programs.extension));
        }
        record.insert("drawLimits".into(), json!(draw_limits));
        record.insert("checkAttackOnKing".into(), json!(check_attack_on_king));
        if custom
            || opening
                .board
                .cells
                .iter()
                .any(|&piece| !pieces::orthodox(piece))
        {
            adjudication.custom_movement();
        }
        record.remove("number");
        record.remove("seed");
        record.insert("game".into(), json!("chess"));
        let field = if matches!(geo, Geometry::Hexagon(_) | Geometry::Graph) {
            "position"
        } else {
            "fen"
        };
        if matches!(geo, Geometry::Graph) {
            record.insert(
                "board".into(),
                json!({"vertices":graph.vertices,"edges":graph.edges}),
            );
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
            transition: algebraic,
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
            castles: opening.castles,
            geo,
            patterns,
            check_attack_on_king,
            adjudication,
            draw_limits,
        };
        let text = opening.source.resolve(&mut game)?;
        record.insert(field.into(), Value::String(text));
        game.info.extra["resolved"] = resolved;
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
