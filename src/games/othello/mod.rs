use crate::{
    game::*,
    graph::{compass, Grid},
    moves::*,
    Result,
};
use serde_json::{json, Value};

pub struct Othello {
    info: Info,
    grid: Grid,
}
#[derive(Clone)]
pub struct Discs {
    cells: Vec<usize>,
    legal: Vec<usize>,
    scores: [usize; 2],
}

impl Othello {
    pub fn new(config: &Value) -> Result<Self> {
        let grid: Grid = serde_json::from_value(config["dimensions"].clone()).map_err(|_| {
            "Choose a whole-number board width of at least 2 and height of at least 2."
        })?;
        let grid = grid.check(2)?;
        let mut info = Info::new("othello", "Othello", grid.graph());
        info.features.forced = true;
        Ok(Self { info, grid })
    }
    fn flips(&self, cells: &[usize], i: usize, color: usize) -> Vec<usize> {
        let mut flipped = vec![];
        for direction in compass() {
            let start = flipped.len();
            let mut target = self.grid.step(i, direction);
            while let Some(j) = target.filter(|&j| cells[j] == 3 - color) {
                flipped.push(j);
                target = self.grid.step(j, direction);
            }
            if !target.is_some_and(|j| cells[j] == color) {
                flipped.truncate(start)
            }
        }
        flipped
    }
    fn position(&self, cells: Vec<usize>, actor: usize, ply: usize) -> Position<Discs> {
        let cells_ref = &cells;
        let playable = |color| {
            (0..cells.len())
                .filter(move |&i| cells_ref[i] == 0 && !self.flips(cells_ref, i, color).is_empty())
        };
        let legal: Vec<_> = playable(actor + 1).collect();
        let scores = [1, 2].map(|color| cells.iter().filter(|&&n| n == color).count());
        let result = (legal.is_empty() && playable(2 - actor).next().is_none()).then(|| {
            let winners = (0..2).filter(|&i| scores[i] > scores[1 - i]).collect();
            Outcome::new("no-moves", winners, "Neither player can move")
        });
        Position {
            state: Discs {
                cells,
                legal,
                scores,
            },
            actor,
            ply,
            result,
        }
    }
}
impl Game for Othello {
    type State = Discs;
    fn info(&self) -> &Info {
        &self.info
    }
    fn initial(&self) -> Result<Position<Discs>> {
        let Grid { width, height } = self.grid;
        let mut cells = vec![0; self.grid.len()];
        let c = (height - 2) / 2 * width + (width - 2) / 2;
        cells[c] = 2;
        cells[c + width + 1] = 2;
        cells[c + 1] = 1;
        cells[c + width] = 1;
        Ok(self.position(cells, 0, 0))
    }
    fn view(&self, p: &Position<Discs>) -> Value {
        let mut v = p.view(pieces(&p.state.cells, "disc"));
        v["scores"] = json!(p.state.scores);
        v
    }
    fn draft(&self, p: &Position<Discs>, prefix: &[usize]) -> Draft {
        match prefix {
            [] if p.state.legal.is_empty() => Draft::done(Choice::pass()),
            [] => Draft::next(p.state.legal.clone()),
            &[i] if p.state.legal.contains(&i) => Draft::done(Choice::at(
                i,
                format!("{} {}", self.info.seats[p.actor], self.info.board.name(i)),
            )),
            _ => Draft::default(),
        }
    }
    fn play(&self, p: &Position<Discs>, choice: &Choice) -> Result<Position<Discs>> {
        let mut cells = p.state.cells.clone();
        if let &[i] = choice.selections.as_slice() {
            for j in self.flips(&cells, i, p.actor + 1) {
                cells[j] = p.actor + 1
            }
            cells[i] = p.actor + 1;
        }
        Ok(self.position(cells, 1 - p.actor, p.ply + 1))
    }
    fn forced(&self, p: &Position<Discs>) -> Option<Move> {
        (p.result.is_none() && p.state.legal.is_empty()).then(Move::default)
    }
}
