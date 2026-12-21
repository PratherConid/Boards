mod adjudication;
mod ai;
mod castling;
mod fen;
pub(crate) mod geometry;
mod input;
mod labeled;
mod material;
mod movement;
mod notation;
mod opening;
mod patterns;
mod pieces;
pub(crate) mod program;
mod setup;
#[cfg(all(feature = "training", not(target_arch = "wasm32")))]
pub(crate) use setup::sample_opening;
#[cfg(test)]
mod tests;

use crate::{datalog::Budget, game::*, moves::*, Id, Result};
use adjudication::{Adjudication, DrawLimits};
use castling::Castle;
use geometry::Geometry;
use movement::{Key, Step};
use patterns::Patterns;
use pieces::Pieces;
use program::Movement;
use serde_json::{json, Value};
use std::{collections::BTreeMap, rc::Rc};

const PAWN: i8 = 1;
const KNIGHT: i8 = 2;
const BISHOP: i8 = 3;
const ROOK: i8 = 4;
const QUEEN: i8 = 5;
const KING: i8 = 6;
const CANNON: i8 = 7;
const ELEPHANT: i8 = 8;
const HORSE: i8 = 9;
const GENERAL: i8 = 10;
const ADVISOR: i8 = 11;
const CHARIOT: i8 = 12;
const SOLDIER: i8 = 13;
pub(crate) const NAMES: [&str; 14] = [
    "", "pawn", "knight", "bishop", "rook", "queen", "king", "cannon", "elephant", "horse",
    "general", "advisor", "chariot", "soldier",
];
const PROMOTIONS: [i8; 4] = [QUEEN, ROOK, BISHOP, KNIGHT];

// Even the built-in rules need more joins as the board grows.
pub(crate) fn evaluation_budget(vertices: usize, per_block: usize) -> Budget {
    Budget::new(per_block.saturating_mul(vertices.div_ceil(512)))
}

fn seat(side: i8) -> usize {
    usize::from(side < 0)
}

#[derive(Clone)]
struct Board {
    cells: Vec<i8>,
    side: i8,
    rights: u8,
    ep: Option<Id>,
    half: u64,
    full: u64,
}
impl Board {
    fn budget(&self) -> Budget {
        // Allow for an attack query per candidate when king safety is enabled.
        evaluation_budget(self.cells.len(), 5_000_000)
    }

    fn validate_royals(cells: &[i8]) -> Result<()> {
        if [1, -1].iter().any(|&side| {
            cells
                .iter()
                .filter(|&&p| p * side > 0 && pieces::royal(p))
                .count()
                != 1
        }) {
            return Err("Each side needs exactly one King or General.".into());
        }
        Ok(())
    }

    fn royal(&self, side: i8) -> usize {
        self.cells
            .iter()
            .position(|&p| p * side > 0 && pieces::royal(p))
            .unwrap()
    }
    fn has_piece(&self, side: i8) -> bool {
        self.cells
            .iter()
            .any(|&p| p * side > 0 && !pieces::royal(p))
    }
}

#[derive(serde::Serialize)]
#[cfg_attr(feature = "view-types", derive(ts_rs::TS), ts(optional_fields))]
#[serde(rename_all = "camelCase")]
pub struct ChessMetadata<'a> {
    #[cfg_attr(feature = "view-types", ts(type = "Record<ChessProgramName, string>"))]
    programs: &'a BTreeMap<String, String>,
    #[cfg_attr(feature = "view-types", ts(type = "Record<ChessPieceName, string>"))]
    piece_symbols: BTreeMap<&'a str, char>,
    #[serde(skip_serializing_if = "Option::is_none")]
    rectangle: Option<ChessRectangle>,
}

/// Only a rectangular grid has the two flat board styles. The river and
/// diagonals come from the same coordinates and relations as the move rules.
#[derive(serde::Serialize)]
#[cfg_attr(feature = "view-types", derive(ts_rs::TS))]
#[serde(rename_all = "camelCase")]
struct ChessRectangle {
    width: usize,
    height: usize,
    river: f64,
    #[cfg_attr(feature = "view-types", ts(as = "Vec<[usize; 2]>"))]
    palace_diagonals: Vec<[Id; 2]>,
}

pub struct Chess {
    info: Info,
    programs: program::Sources,
    start: Board,
    opening: setup::RecordedOpening,
    geo: Geometry,
    castles: Vec<Castle>,
    patterns: Patterns,
    movement: Movement,
    pieces: Pieces,
    check_attack_on_king: bool,
    adjudication: Adjudication,
    draw_limits: DrawLimits,
}
#[derive(Clone)]
pub struct State {
    board: Board,
    history: Vec<Rc<Key>>,
    moves: Vec<Step>,
    claims: Vec<Step>,
    can_win: [bool; 2],
    in_check: bool,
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
    fn position(&self, b: Board, ply: usize, mut history: Vec<Rc<Key>>) -> Result<Position<State>> {
        let mut work = b.budget();
        let in_check = self.check(&b, b.side, &mut work)?;
        let moves = self.legal(&b, &mut work)?;
        let can_win = self.can_win(&b, &moves, &mut work)?;
        let actor = seat(b.side);
        history.push(Rc::new(b.key(&moves)));
        let mut s = State {
            board: b,
            history,
            moves,
            claims: vec![],
            can_win,
            in_check,
            notation: None,
        };
        let result = self.ending(&s);
        if result.is_none() {
            self.find_claims(&mut s);
        }
        Ok(Position {
            state: s,
            actor: actor.into(),
            ply,
            result,
        })
    }
}
impl Game for Chess {
    type State = State;
    fn setup(&self) -> impl serde::Serialize + '_ {
        self.record_setup()
    }
    fn metadata(&self) -> GameMetadata<'_> {
        GameMetadata::Chess(ChessMetadata {
            programs: self.programs.record(),
            piece_symbols: self.pieces.symbols(),
            rectangle: match self.geo {
                Geometry::Rectangle(grid) => Some(ChessRectangle {
                    width: grid.width,
                    height: grid.height,
                    river: geometry::river(&self.info.board),
                    palace_diagonals: self.movement.palace_diagonals(),
                }),
                _ => None,
            },
        })
    }
    fn info(&self) -> &Info {
        &self.info
    }
    fn initial(&self) -> Result<Position<State>> {
        self.position(self.start.clone(), 0, vec![])
    }
    fn fields(&self) -> &[&str] {
        &["command", "squares", "promotion"]
    }
    fn random_move(
        &self,
        p: &Position<State>,
        prefix: &[usize],
        rng: &mut Sampler,
    ) -> Result<Choice> {
        if !prefix.is_empty() {
            return self.random_continuation(p, prefix, rng);
        }
        let moves = &p.state.moves;
        Ok(self.choice(moves[rng.index(moves.len())], false))
    }
    fn draft(&self, p: &Position<State>, a: &[usize]) -> Draft {
        self.choices(&p.state, a)
    }
    fn view<'a>(&'a self, p: &'a Position<State>) -> BoardView<'a> {
        let b = &p.state.board;
        let pieces = b
            .cells
            .iter()
            .map(|&piece| {
                if piece == 0 {
                    return None;
                }
                Some(PieceView {
                    symbol: (!pieces::orthodox(piece)).then(|| self.pieces.symbol(piece.abs())),
                    ..PieceView::new(self.pieces.name(piece), seat(piece))
                })
            })
            .collect();
        let mut view = BoardView::new(GameView::Chess, pieces);
        if p.state.in_check {
            view.notice = Some("Check".into());
            view.highlighted = Some(vec![b.royal(b.side).into()].into());
        }
        view.scores = self
            .adjudication
            .scores(p.result.as_ref(), b.side)
            .map(Into::into);
        view
    }
    fn play(&self, p: &Position<State>, choice: &Choice) -> Result<Position<State>> {
        if choice.r#move.fields.contains_key("command") {
            let mut next = p.clone();
            next.state.notation = None;
            next.result = Some(Outcome::new(Termination::Claim, vec![], "Draw claimed"));
            return Ok(next);
        }
        let s = &p.state;
        let offsets = choice.offsets();
        let &m = s
            .moves
            .iter()
            .find(|&&m| self.selections(m, false) == offsets)
            .ok_or("That move is illegal.")?;
        let b = self.advance(&s.board, m);
        let target = s.board.cells[m.to.index()];
        let mut next = if m.castle.is_none() && pieces::royal(target) {
            Self::royal_capture(b, p.ply + 1, target)
        } else {
            let history = if b.half == 0 || b.rights != s.board.rights {
                vec![]
            } else {
                s.history.clone()
            };
            self.position(b, p.ply + 1, history)?
        };
        if self.info.features.notation {
            let mut text = self.san(s, m);
            if next.state.in_check {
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

#[cfg(all(feature = "training", not(target_arch = "wasm32")))]
pub(crate) fn generated(mut setup: crate::generated::Generated) -> Result<(Value, Value)> {
    crate::chess::sample_opening(&mut setup.rules, &mut setup.origin, setup.seed)?;
    Ok(setup.flat("chess"))
}
