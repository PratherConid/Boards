mod ai;
mod movement;
mod opening;
mod setup;

use crate::{game::*, moves::*, Id, Result};
use movement::{Movement, Routes};
use serde_json::{json, Value};
use std::rc::Rc;

const ARROW: u64 = 3;

pub struct Amazons {
    info: Info,
    layout: crate::chess::geometry::BoardLayout,
    sources: crate::chess::program::Sources,
    start: opening::Opening,
    movement: Movement,
}

#[derive(Clone)]
pub struct State {
    cells: Vec<u64>,
    routes: Rc<Routes>,
}

type Board = Position<State>;

impl Amazons {
    fn position(&self, mut cells: Vec<u64>, actor: usize, ply: usize) -> Result<Board> {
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

fn render(cells: &[u64]) -> Vec<Value> {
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
    fn setup(&self) -> impl serde::Serialize + '_ {
        #[derive(serde::Serialize)]
        struct Setup<'a> {
            #[serde(flatten)]
            layout: crate::chess::geometry::RecordedBoard<'a>,
            position: String,
            programs: &'a std::collections::BTreeMap<String, String>,
        }
        Setup {
            layout: self.layout.record(&self.info.board),
            position: self.start.text(&self.info.board),
            programs: self.sources.record(),
        }
    }
    fn info(&self) -> &Info {
        &self.info
    }
    fn initial(&self) -> Result<Board> {
        self.position(self.start.cells.clone(), self.start.actor.index(), 0)
    }
    fn view(&self, p: &Board) -> Value {
        board_view(render(&p.state.cells))
    }
    fn fields(&self) -> &[&str] {
        &["route", "arrow"]
    }
    fn random_move(&self, p: &Board, prefix: &[usize], rng: &mut Sampler) -> Result<Choice> {
        let route = rng.choose(
            p.state
                .routes
                .iter()
                .flat_map(|(&from, landings)| {
                    landings.iter().flat_map(move |(&to, shots)| {
                        shots.iter().map(move |&arrow| [from, to, arrow])
                    })
                })
                .map(|route| route.map(Id::index))
                .filter(|route| route.starts_with(prefix)),
        )?;
        rng.complete(self, p, route.to_vec())
    }
    fn draft(&self, p: &Board, a: &[usize]) -> Draft {
        let routes = &p.state.routes;
        let Some(from) = a.first() else {
            return Draft::next(routes.keys().map(|id| id.index()).collect());
        };
        let Some(landings) = routes.get(&Id::from(*from)) else {
            return Draft::default();
        };
        let Some(to) = a.get(1) else {
            return Draft::next(landings.keys().map(|id| id.index()).collect())
                .hint("Choose a landing cell");
        };
        let Some(shots) = landings.get(&Id::from(*to)) else {
            return Draft::default();
        };
        let Some(&arrow) = a.get(2) else {
            return Draft::next(Id::offsets(shots)).hint("Choose the cell to block");
        };
        if a.len() != 3 || !shots.contains(&arrow.into()) {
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
        p.state.routes.get(&from.into())?.get(&to.into())?;
        let mut cells = p.state.cells.clone();
        cells.swap(from, to);
        Some(render(&cells))
    }
    fn play(&self, p: &Board, c: &Choice) -> Result<Board> {
        let a = c.offsets();
        let mut cells = p.state.cells.clone();
        cells.swap(a[0], a[1]);
        cells[a[2]] = ARROW;
        self.position(cells, 1 - p.actor.index(), p.ply + 1)
    }
}

#[cfg(all(feature = "training", not(target_arch = "wasm32")))]
pub(crate) fn generated(mut setup: crate::generated::Generated) -> Result<(Value, Value)> {
    crate::chess::sample_opening(&mut setup.rules, &mut setup.origin, setup.seed)?;
    Ok(setup.flat("amazons"))
}
