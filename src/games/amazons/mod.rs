use crate::{
    game::*,
    graph::{compass, Grid},
    moves::*,
    Result,
};
use serde_json::{json, Value};

pub struct Amazons(Info);
type Board = Position<Vec<usize>>;
impl Amazons {
    pub fn new() -> Self {
        let mut info = Info::new("amazons", "Amazons", Grid::square(10).graph().lowercase());
        info.seats = vec!["White".into(), "Black".into()];
        info.colors = vec!["#f5f4ee".into(), "#262a33".into(), "#673e32".into()];
        info.features.preview = true;
        Self(info)
    }
}
fn slides(cells: &[usize], from: usize, vacated: Option<usize>) -> Vec<usize> {
    let mut targets = vec![];
    for d in compass() {
        let mut cursor = from;
        while let Some(i) = Grid::square(10).step(cursor, d) {
            if cells[i] != 0 && Some(i) != vacated {
                break;
            }
            targets.push(i);
            cursor = i;
        }
    }
    targets
}
fn starts(p: &Board) -> Vec<usize> {
    (0..100)
        .filter(|&i| {
            p.state[i] == p.actor + 1
                && compass().any(|d| Grid::square(10).step(i, d).is_some_and(|j| p.state[j] == 0))
        })
        .collect()
}
fn render(cells: &[usize]) -> Vec<Value> {
    let mut v = pieces(cells, "amazon");
    for (i, &n) in cells.iter().enumerate() {
        if n == 3 {
            v[i]["kind"] = json!("arrow")
        }
    }
    v
}
impl Game for Amazons {
    type State = Vec<usize>;
    fn info(&self) -> &Info {
        &self.0
    }
    fn initial(&self) -> Board {
        let mut cells = vec![0; 100];
        for i in [3, 6, 30, 39] {
            cells[i] = 1;
            cells[(9 - i / 10) * 10 + i % 10] = 2
        }
        Position::new(cells, 0, 0)
    }
    fn view(&self, p: &Board) -> Value {
        p.view(render(&p.state))
    }
    fn fields(&self) -> &[&str] {
        &["route", "arrow"]
    }
    fn random_move(&self, p: &Board, rng: &mut Sampler) -> Result<Choice> {
        let route = rng.choose(starts(p).into_iter().flat_map(|from| {
            slides(&p.state, from, None)
                .into_iter()
                .flat_map(move |to| {
                    slides(&p.state, to, Some(from))
                        .into_iter()
                        .map(move |arrow| [from, to, arrow])
                })
        }))?;
        rng.complete(self, p, route.to_vec())
    }
    fn draft(&self, p: &Board, a: &[usize]) -> Draft {
        let Some(&from) = a.first() else {
            return Draft::next(starts(p));
        };
        if p.state[from] != p.actor + 1 || a.len() > 3 {
            return Draft::default();
        }
        let targets = slides(&p.state, from, None);
        let Some(&to) = a.get(1) else {
            return Draft::next(targets).hint("Choose a landing square");
        };
        if !targets.contains(&to) {
            return Draft::default();
        }
        let shots = slides(&p.state, to, Some(from));
        let Some(&arrow) = a.get(2) else {
            return Draft::next(shots).hint("Choose the square to block");
        };
        if !shots.contains(&arrow) {
            return Draft::default();
        }
        let board = &self.0.board;
        Draft::done(Choice::new(
            a,
            format!(
                "{}–{} / {}",
                board.name(from),
                board.name(to),
                board.name(arrow)
            ),
            [("route", vertices(&a[..2])), ("arrow", vertex(arrow))],
        ))
    }
    fn preview(&self, p: &Board, a: &[usize]) -> Option<Vec<Value>> {
        if a.len() < 2 || self.inspect(p, &a[..2]).next.is_empty() {
            return None;
        }
        let mut cells = p.state.clone();
        cells.swap(a[0], a[1]);
        Some(render(&cells))
    }
    fn play(&self, p: &Board, c: &Choice) -> Result<Board> {
        let a = &c.selections;
        let mut next = Position::new(p.state.clone(), 1 - p.actor, p.ply + 1);
        next.state.swap(a[0], a[1]);
        next.state[a[2]] = 3;
        if starts(&next).is_empty() {
            next.result = Some(Outcome::new("no-moves", vec![p.actor], "No legal move"))
        }
        Ok(next)
    }
}
