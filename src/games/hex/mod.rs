mod ai;
#[cfg(all(feature = "training", not(target_arch = "wasm32")))]
pub(crate) mod generator;
use crate::{
    game::*,
    graph::{Grid, Layout},
    moves::*,
    Id, Result,
};
use serde_json::Value;
const COLORS: [&str; 2] = ["Red", "Blue"];
pub struct Hex {
    info: Info,
    settings: Settings,
    goals: [(Vec<Id>, Vec<Id>); 2],
}
#[derive(serde::Serialize)]
struct Settings {
    size: usize,
    swap: bool,
}
#[derive(Clone)]
pub struct State {
    cells: Vec<u64>,
    colors: [Id; 2],
    chain: Vec<Id>,
}
impl Hex {
    pub fn new(config: &Value) -> Result<Self> {
        let size = Grid::read_size(config.get("size"))?;
        let swap = match config.get("swap") {
            None => None,
            Some(Value::Bool(value)) => Some(*value),
            _ => return Err("The Hex swap setting must be true or false.".into()),
        };
        Self::from_options(size, swap)
    }

    fn from_options(size: Option<usize>, swap: Option<bool>) -> Result<Self> {
        let size = size.unwrap_or(11);
        let swap = swap.unwrap_or(true);
        let board = Grid::square(size).build(Layout::Hex)?;
        let mut info = Info::new(GameId::Hex, "Hex", board);
        let goals: [(Vec<_>, Vec<_>); 2] = [
            (
                (0..size).map(Id::from).collect(),
                (size * size - size..size * size).map(Id::from).collect(),
            ),
            (
                (0..size).map(|i| i * size).map(Id::from).collect(),
                (1..=size).map(|i| i * size - 1).map(Id::from).collect(),
            ),
        ];
        info.seats = vec!["Player 1".into(), "Player 2".into()];
        info.colors = vec!["#b14b3f".into(), "#385d9c".into()];
        info.palette.push(MoveOption::new("swap", "Swap colors"));
        info.markers = goals
            .iter()
            .enumerate()
            .map(|(color, (first, last))| VertexMarker {
                color,
                label: format!("{} goal edge", COLORS[color]),
                vertices: first.iter().chain(last).copied().collect(),
            })
            .collect();
        Ok(Self {
            info,
            settings: Settings { size, swap },
            goals,
        })
    }
    fn connection(&self, cells: &[u64], color: Id) -> Vec<Id> {
        let (first, last) = &self.goals[color.index()];
        let mut parent = vec![None; cells.len()];
        let mut queue = std::collections::VecDeque::new();
        for &id in first {
            let i = id.index();
            if cells[i] == color.value() + 1 {
                queue.push_back(i);
                parent[i] = Some(i)
            }
        }
        while let Some(i) = queue.pop_front() {
            if last.contains(&i.into()) {
                let mut chain = vec![Id::from(i)];
                let mut at = i;
                while let Some(prev) = parent[at].filter(|&p| p != at) {
                    chain.push(prev.into());
                    at = prev
                }
                return chain;
            }
            for j in self.info.board.adjacent(i) {
                if cells[j] == color.value() + 1 && parent[j].is_none() {
                    parent[j] = Some(i);
                    queue.push_back(j)
                }
            }
        }
        vec![]
    }
}
impl Game for Hex {
    type State = State;
    fn setup(&self) -> impl serde::Serialize + '_ {
        &self.settings
    }
    fn info(&self) -> &Info {
        &self.info
    }
    fn initial(&self) -> Result<Position<State>> {
        Ok(Position::new(
            State {
                cells: vec![0; self.info.board.len()],
                colors: [0, 1].map(Id::from),
                chain: vec![],
            },
            0,
            0,
        ))
    }
    fn view<'a>(&'a self, p: &'a Position<State>) -> BoardView<'a> {
        let mut view = BoardView::new(GameView::Hex, stones(&p.state.cells, &COLORS));
        view.seat_colors = Some(p.state.colors.map(|id| id.index() as i64).into());
        view.highlighted = Some(p.state.chain.as_slice().into());
        if self.settings.swap && p.ply == 1 && p.result.is_none() {
            view.notice = Some("Place a stone or swap colors".into());
        }
        view
    }
    fn fields(&self) -> &[&str] {
        &["at", "opening"]
    }
    fn draft(&self, p: &Position<State>, a: &[usize]) -> Draft {
        let cells = &p.state.cells;
        let swap = self.settings.swap && p.ply == 1;
        match *a {
            [] => {
                let mut next: Vec<_> = (0..cells.len()).filter(|&i| cells[i] == 0).collect();
                if swap {
                    next.push(cells.len())
                }
                Draft::next(next)
            }
            [i] if i == cells.len() && swap => {
                Draft::done(Choice::new(a, "Swap colors", [("opening", option("swap"))]))
            }
            [i] if cells.get(i) == Some(&0) => Draft::done(Choice::at(
                i,
                format!(
                    "{} {}",
                    COLORS[p.state.colors[p.actor.index()].index()],
                    self.info.board.name(i)
                ),
            )),
            _ => Draft::default(),
        }
    }
    fn play(&self, p: &Position<State>, c: &Choice) -> Result<Position<State>> {
        let mut next = Position::new(p.state.clone(), 1 - p.actor.index(), p.ply + 1);
        let i = c.selections[0].index();
        if i == self.info.board.len() {
            next.state.colors.swap(0, 1)
        } else {
            let color = p.state.colors[p.actor.index()];
            next.state.cells[i] = color.value() + 1;
            next.state.chain = self.connection(&next.state.cells, color);
            if !next.state.chain.is_empty() {
                next.result = Some(Outcome::new(
                    Termination::Goal,
                    vec![p.actor.index()],
                    "Connected opposite edges",
                ))
            }
        }
        Ok(next)
    }
}
