use super::{
    castling::Castling,
    geometry::{BoardLayout, BoardRequest, RecordedBoard},
    opening::{Generation, Opening},
    *,
};
use crate::graph::Graph;
use serde::{Deserialize, Serialize};

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct Request {
    #[serde(flatten)]
    pub board: BoardRequest,
    #[serde(flatten)]
    pub start: Start,
    #[serde(default, deserialize_with = "crate::game::present")]
    pub opening: Option<String>,
    #[serde(default, deserialize_with = "crate::game::present")]
    pub palace_centers: Option<[String; 2]>,
    #[serde(default)]
    pub base_definitions: String,
    #[serde(default)]
    pub custom_pieces: Vec<pieces::CustomPiece>,
    #[serde(default, deserialize_with = "DrawLimits::parse")]
    pub draw_limits: DrawLimits,
    #[serde(default = "check_king")]
    pub check_attack_on_king: bool,
}

pub(super) fn check_king() -> bool {
    true
}

#[derive(Deserialize)]
pub(super) struct Start {
    pub fen: Option<String>,
    pub position: Option<String>,
    pub number: Option<usize>,
    pub seed: Option<u32>,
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
    fn build(self, board: BoardRequest, pieces: &Pieces, xiangqi: bool) -> Result<Setup> {
        let (layout, geo, graph) = board.build(BoardLayout::Standard {})?;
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
            base_definitions: &self.programs.extension,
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
        let request = serde_json::from_value(config)
            .map_err(|e| format!("Invalid Chess configuration: {e}"))?;
        Self::from_request(request)
    }

    pub(super) fn from_request(request: Request) -> Result<Self> {
        let Request {
            board,
            start,
            opening,
            palace_centers: centers,
            base_definitions,
            custom_pieces,
            draw_limits,
            check_attack_on_king,
        } = request;
        let pieces = Pieces::new(custom_pieces)?;
        let xiangqi = match opening.as_deref() {
            None => false,
            Some("xiangqi") => true,
            _ => return Err("Unknown Chess opening.".into()),
        };
        let programs = program::Sources::chess(base_definitions)?;
        let custom = !pieces.custom.is_empty() || !programs.extension.is_empty();
        draw_limits.validate()?;
        let Setup {
            title,
            layout,
            geo,
            graph,
            mut patterns,
            mut opening,
            mut adjudication,
            algebraic,
        } = start.build(board, &pieces, xiangqi)?;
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
        let mut info = Info::new(GameId::Chess, "Chess", graph);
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
        .map(|(id, label)| MoveOption::new(id, label))
        .into();
        info.features = Features {
            draw: true,
            notation: algebraic,
            ..Features::default()
        };
        info.settings = vec![
            Setting::new(
                "Check Attack on King or General",
                if check_attack_on_king { "On" } else { "Off" },
            ),
            draw_limits.setting(),
        ];
        info.markers.extend(geo.wraparound_marker());
        let mut game = Self {
            movement,
            pieces,
            programs,
            info,
            start: opening.board,
            opening: RecordedOpening {
                layout,
                text: String::new(),
                palace_centers,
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
