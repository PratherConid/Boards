mod adjudication;
mod castling;
mod fen;
mod geometry;
mod input;
mod movement;
mod notation;
#[cfg(test)]
mod tests;

use crate::{game::*, graph::Grid, moves::*, Result};
use castling::Castle;
use geometry::Geometry;
use movement::{Key, Step};
use serde_json::{json, Value};
use std::rc::Rc;

const PAWN: i8 = 1;
const KNIGHT: i8 = 2;
const BISHOP: i8 = 3;
const ROOK: i8 = 4;
const QUEEN: i8 = 5;
const KING: i8 = 6;
const NAMES: [&str; 7] = ["", "pawn", "knight", "bishop", "rook", "queen", "king"];
const PROMOTIONS: [i8; 4] = [QUEEN, ROOK, BISHOP, KNIGHT];
fn seat(side: i8) -> usize {
    usize::from(side < 0)
}

#[derive(Clone)]
struct Board {
    cells: Vec<i8>,
    side: i8,
    rights: u8,
    ep: Option<usize>,
    half: u64,
    full: u64,
}
impl Board {
    fn king(&self, side: i8) -> usize {
        self.cells.iter().position(|&n| n == side * KING).unwrap()
    }
    fn has_piece(&self, side: i8) -> bool {
        self.cells.iter().any(|&p| p * side > 0 && p.abs() != KING)
    }
}
pub struct Chess {
    info: Info,
    start: Board,
    geo: Geometry,
    castles: Vec<Castle>,
    random: bool,
    hex: bool,
    algebraic: bool,
}
#[derive(Clone)]
pub struct State {
    board: Board,
    history: Vec<Rc<Key>>,
    moves: Vec<Step>,
    claims: Vec<Step>,
    can_mate: [bool; 2],
    notation: Option<String>,
}
impl State {
    fn repeats(&self) -> usize {
        self.history
            .iter()
            .filter(|&k| Some(k) == self.history.last())
            .count()
    }
}
impl Chess {
    pub fn new(config: &Value) -> Result<Self> {
        let variant = config
            .get("variant")
            .map_or(Some("standard"), Value::as_str)
            .ok_or("Unknown Chess variant.")?;
        let random = variant == "chess960";
        let hex = variant == "hexagonal";
        if !random && !hex && variant != "standard" {
            return Err("Unknown Chess variant.".into());
        }
        let invalid = "Experimental chess boards use 4 to 16 squares per side.";
        let grid = if let Some(d) = config.get("dimensions") {
            serde_json::from_value::<Grid>(d.clone()).map_err(|_| invalid)?
        } else {
            Grid::square(8)
        };
        let Grid { width, height } = grid;
        if !(4..=16).contains(&width) || !(4..=16).contains(&height) {
            return Err(invalid.into());
        }
        let wrap = config["dimensions"]
            .get("wrapFiles")
            .map_or(Some(false), Value::as_bool)
            .ok_or("Set whether Chess files wrap.")?;
        let standard = width == 8 && height == 8 && !wrap;
        if random && !standard {
            return Err("Chess960 uses a flat 8×8 board.".into());
        }
        let mut resolved = json!({"game":"chess","variant":variant,"dimensions":{"width":width,"height":height,"wrapFiles":wrap}});
        let (geo, graph, start, castles) = if hex {
            if !standard || !config["fen"].is_null() {
                return Err("Hexagonal Chess uses its own starting board.".into());
            }
            let (geo, graph, board) = Geometry::hexagonal();
            (geo, graph, board, vec![])
        } else {
            let fen = if let Some(fen) = config.get("fen") {
                fen.as_str()
                    .ok_or("Invalid Chess starting FEN.")?
                    .trim()
                    .to_owned()
            } else if random {
                let n = config
                    .get("number")
                    .map_or(Some(518), Value::as_u64)
                    .filter(|&n| n < 960)
                    .ok_or("Chess960 position numbers range from 0 to 959.")?;
                fen::randomized(n as usize)
            } else {
                fen::opening(grid, standard)?
            };
            let (start, castles) = fen::parse(&fen, grid, standard, random)?;
            resolved["fen"] = json!(fen);
            let (geo, graph) = Geometry::rectangle(grid, wrap);
            (geo, graph, start, castles)
        };
        let algebraic = !hex && standard;
        let mut info = Info::new("chess", "Chess", graph);
        info.title = if hex {
            "Hexagonal Chess".into()
        } else if random {
            "Chess960".into()
        } else if wrap {
            "Cylinder Chess".into()
        } else if standard {
            "Chess".into()
        } else {
            format!("Chess · {width}×{height}")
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
        info.extra = json!({"resolved":resolved});
        if wrap {
            let ends: Vec<_> = (0..grid.len())
                .filter(|i| i % width == 0 || i % width == width - 1)
                .collect();
            info.extra["markers"] = json!([{"vertices":ends,"color":2,"label":"Wraparound file"}]);
        }
        let game = Self {
            info,
            start,
            geo,
            castles,
            hex,
            random,
            algebraic,
        };
        if game.check(&game.start, -game.start.side) {
            return Err("The side that just moved cannot be in check.".into());
        }
        Ok(game)
    }

    fn position(&self, b: Board, ply: usize, mut history: Vec<Rc<Key>>) -> Position<State> {
        let moves = self.legal(&b);
        let can_mate = self.can_mate(&b, &moves);
        let actor = seat(b.side);
        history.push(Rc::new(self.key(&b)));
        let mut s = State {
            board: b,
            history,
            moves,
            claims: vec![],
            can_mate,
            notation: None,
        };
        let result = self.ending(&s);
        if result.is_none() && (s.board.half >= 99 || s.history.len() >= 8) {
            let mut seen = std::collections::HashMap::new();
            for key in &s.history {
                *seen.entry(key.as_ref()).or_insert(0) += 1
            }
            for &m in &s.moves {
                let next = self.advance(&s.board, m);
                if next.half >= 100 || seen.get(&self.key(&next)).is_some_and(|&n| n >= 2) {
                    s.claims.push(m)
                }
            }
        }
        Position {
            state: s,
            actor,
            ply,
            result,
        }
    }
}
impl Game for Chess {
    type State = State;
    fn info(&self) -> &Info {
        &self.info
    }
    fn initial(&self) -> Position<State> {
        self.position(self.start.clone(), 0, vec![])
    }
    fn fields(&self) -> &[&str] {
        &["command", "squares", "promotion"]
    }
    fn random_move(&self, p: &Position<State>, rng: &mut Sampler) -> Result<Choice> {
        let moves = &p.state.moves;
        Ok(self.choice(moves[rng.index(moves.len())], false))
    }
    fn draft(&self, p: &Position<State>, a: &[usize]) -> Draft {
        self.choices(&p.state, a)
    }
    fn view(&self, p: &Position<State>) -> Value {
        let b = &p.state.board;
        let mut v = p.view(
            b.cells
                .iter()
                .map(|&piece| {
                    if piece == 0 {
                        Value::Null
                    } else {
                        json!({"kind":NAMES[piece.unsigned_abs() as usize],"color":seat(piece)})
                    }
                })
                .collect(),
        );
        if self.check(b, b.side) {
            v["notice"] = json!("Check")
        }
        if self.hex && p.result.as_ref().is_some_and(|r| r.kind == "stalemate") {
            v["scores"] = if b.side > 0 {
                json!([0.25, 0.75])
            } else {
                json!([0.75, 0.25])
            }
        }
        v
    }
    fn play(&self, p: &Position<State>, choice: &Choice) -> Result<Position<State>> {
        if choice.r#move.fields.contains_key("command") {
            let mut next = p.clone();
            next.state.notation = None;
            next.result = Some(Outcome::new("claim", vec![], "Draw claimed"));
            return Ok(next);
        }
        let s = &p.state;
        let &m = s
            .moves
            .iter()
            .find(|&&m| self.selections(m, false) == choice.selections)
            .ok_or("That move is illegal.")?;
        let b = self.advance(&s.board, m);
        let history = if b.half == 0 || b.rights != s.board.rights {
            vec![]
        } else {
            s.history.clone()
        };
        let mut next = self.position(b, p.ply + 1, history);
        if self.algebraic {
            let mut text = self.san(s, m);
            if self.check(&next.state.board, next.state.board.side) {
                text.push(if next.state.moves.is_empty() {
                    '#'
                } else {
                    '+'
                })
            }
            next.state.notation = Some(text)
        }
        Ok(next)
    }
    fn notation(&self, p: &Position<State>, text: &str) -> Result<Move> {
        self.parse_san(p, text)
    }
    fn transition(&self, p: &Position<State>, _m: &Move) -> Option<String> {
        p.state.notation.clone()
    }
    fn resign(&self, p: &Position<State>, actor: usize) -> Result<Position<State>> {
        self.loss(p, actor, false)
    }
    fn timeout(&self, p: &Position<State>, actor: usize) -> Result<Position<State>> {
        self.loss(p, actor, true)
    }
}
