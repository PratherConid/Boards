mod movement;
mod opening;
mod setup;

use crate::{game::*, moves::*, Result};
use movement::{Movement, Routes};
use serde_json::{json, Value};
use std::rc::Rc;

const ARROW: usize = 3;

pub struct Amazons {
    info: Info,
    start: opening::Opening,
    movement: Movement,
}

#[derive(Clone)]
pub struct State {
    cells: Vec<usize>,
    routes: Rc<Routes>,
}

type Board = Position<State>;

impl Amazons {
    fn position(&self, mut cells: Vec<usize>, actor: usize, ply: usize) -> Result<Board> {
        let routes = self
            .movement
            .routes(&mut cells, actor)
            .map_err(|e| format!("Queen program — {e}"))?;
        let mut p = Position::new(
            State {
                cells,
                routes: Rc::new(routes),
            },
            actor,
            ply,
        );
        if p.state.routes.is_empty() {
            p.result = Some(Outcome::new("no-moves", vec![1 - actor], "No legal move"));
        }
        Ok(p)
    }
}

fn render(cells: &[usize]) -> Vec<Value> {
    let mut v = pieces(cells, "amazon");
    for (i, &n) in cells.iter().enumerate() {
        if n == ARROW {
            v[i]["kind"] = json!("arrow")
        }
    }
    v
}

impl Game for Amazons {
    type State = State;
    fn info(&self) -> &Info {
        &self.info
    }
    fn initial(&self) -> Result<Board> {
        self.position(self.start.cells.clone(), self.start.actor, 0)
    }
    fn view(&self, p: &Board) -> Value {
        p.view(render(&p.state.cells))
    }
    fn fields(&self) -> &[&str] {
        &["route", "arrow"]
    }
    fn random_move(&self, p: &Board, rng: &mut Sampler) -> Result<Choice> {
        let route = rng.choose(p.state.routes.iter().flat_map(|(&from, landings)| {
            landings
                .iter()
                .flat_map(move |(&to, shots)| shots.iter().map(move |&arrow| [from, to, arrow]))
        }))?;
        rng.complete(self, p, route.to_vec())
    }
    fn draft(&self, p: &Board, a: &[usize]) -> Draft {
        let routes = &p.state.routes;
        let Some(from) = a.first() else {
            return Draft::next(routes.keys().copied().collect());
        };
        let Some(landings) = routes.get(from) else {
            return Draft::default();
        };
        let Some(to) = a.get(1) else {
            return Draft::next(landings.keys().copied().collect()).hint("Choose a landing cell");
        };
        let Some(shots) = landings.get(to) else {
            return Draft::default();
        };
        let Some(&arrow) = a.get(2) else {
            return Draft::next(shots.clone()).hint("Choose the cell to block");
        };
        if a.len() != 3 || !shots.contains(&arrow) {
            return Draft::default();
        }
        let board = &self.info.board;
        Draft::done(Choice::new(
            a,
            format!(
                "{}–{} / {}",
                board.name(*from),
                board.name(*to),
                board.name(arrow)
            ),
            [("route", vertices(&a[..2])), ("arrow", vertex(arrow))],
        ))
    }
    fn preview(&self, p: &Board, a: &[usize]) -> Option<Vec<Value>> {
        let &[from, to, ..] = a else {
            return None;
        };
        p.state.routes.get(&from)?.get(&to)?;
        let mut cells = p.state.cells.clone();
        cells.swap(from, to);
        Some(render(&cells))
    }
    fn play(&self, p: &Board, c: &Choice) -> Result<Board> {
        let a = &c.selections;
        let mut cells = p.state.cells.clone();
        cells.swap(a[0], a[1]);
        cells[a[2]] = ARROW;
        self.position(cells, 1 - p.actor, p.ply + 1)
    }
}
