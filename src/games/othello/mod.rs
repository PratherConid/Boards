mod ai;
mod matcher;
use crate::{
    game::*,
    graph::{compass, Grid},
    moves::*,
    Result,
};
pub(crate) use matcher::ModelMatcher;
use serde_json::Value;

pub struct Othello {
    info: Info,
    grid: Grid,
}
#[derive(Clone)]
pub struct Discs {
    cells: Vec<u64>,
    legal: Vec<crate::Id>,
    scores: [usize; 2],
}

#[cfg(all(feature = "training", not(target_arch = "wasm32")))]
pub(crate) fn recipe(size: &str) -> Result<Value> {
    let (w, h) = size.split_once('x').unwrap_or((size, size));
    let side = |s: &str| {
        s.parse()
            .map_err(|_| format!("Invalid Othello size '{s}'."))
    };
    let dimensions = Grid {
        width: side(w)?,
        height: side(h)?,
    }
    .check(2)?;
    dimensions
        .width
        .checked_mul(dimensions.height)
        .ok_or("Grid size overflow.")?;
    Ok(serde_json::json!({"game":"othello","dimensions":dimensions}))
}

impl Othello {
    pub fn new(config: &Value) -> Result<Self> {
        let grid = Grid::dimensions(config.get("dimensions"), 8, 2)?;
        let info = Info::new(GameId::Othello, "Othello", grid.graph()?);
        Ok(Self { info, grid })
    }
    /// Directions with bracketed opponent discs and the length of each run.
    /// Legality can stop at the first run. Playing and encoding use all of them.
    fn captures<'a>(
        &'a self,
        cells: &'a [u64],
        i: usize,
        color: u64,
    ) -> impl Iterator<Item = ((i32, i32), usize)> + 'a {
        compass().filter_map(move |direction| {
            let mut count = 0;
            let mut target = self.grid.step(i, direction);
            while let Some(j) = target.filter(|&j| cells[j] == 3 - color) {
                count += 1;
                target = self.grid.step(j, direction);
            }
            (count > 0 && target.is_some_and(|j| cells[j] == color)).then_some((direction, count))
        })
    }

    fn position(&self, cells: Vec<u64>, actor: usize, ply: usize) -> Position<Discs> {
        let cells_ref = &cells;
        let playable = |color| {
            (0..cells.len()).filter(move |&i| {
                cells_ref[i] == 0 && self.captures(cells_ref, i, color).next().is_some()
            })
        };
        let legal: Vec<_> = playable(actor as u64 + 1).map(crate::Id::from).collect();
        let scores = [1, 2].map(|color| cells.iter().filter(|&&n| n == color).count());
        let result = (legal.is_empty() && playable(2 - actor as u64).next().is_none()).then(|| {
            let winners = (0..2).filter(|&i| scores[i] > scores[1 - i]).collect();
            Outcome::new(Termination::NoMoves, winners, "Neither player can move")
        });
        Position {
            state: Discs {
                cells,
                legal,
                scores,
            },
            actor: actor.into(),
            ply,
            result,
        }
    }
}
impl Game for Othello {
    type State = Discs;
    fn setup(&self) -> impl serde::Serialize {
        #[derive(serde::Serialize)]
        struct Setup {
            dimensions: Grid,
        }
        Setup {
            dimensions: self.grid,
        }
    }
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
    fn view<'a>(&'a self, p: &'a Position<Discs>) -> BoardView<'a> {
        let mut view = BoardView::new(GameView::Othello, pieces(&p.state.cells, "disc"));
        view.scores = Some(p.state.scores.map(|n| n as f64).into());
        view
    }
    fn draft(&self, p: &Position<Discs>, prefix: &[usize]) -> Draft {
        match prefix {
            [] if p.state.legal.is_empty() => Draft::done(Choice::pass()),
            [] => Draft::next(crate::Id::offsets(&p.state.legal)),
            &[i] if p.state.legal.contains(&i.into()) => Draft::done(Choice::at(
                i,
                format!(
                    "{} {}",
                    self.info.seats[p.actor.index()],
                    self.info.board.name(i)
                ),
            )),
            _ => Draft::default(),
        }
    }
    fn play(&self, p: &Position<Discs>, choice: &Choice) -> Result<Position<Discs>> {
        let mut cells = p.state.cells.clone();
        if let &[site] = choice.selections.as_slice() {
            let i = site.index();
            let color = p.actor.value() + 1;
            for (direction, count) in self.captures(&p.state.cells, i, color) {
                let mut j = i;
                for _ in 0..count {
                    j = self.grid.step(j, direction).unwrap();
                    cells[j] = color;
                }
            }
            cells[i] = color;
        }
        Ok(self.position(cells, 1 - p.actor.index(), p.ply + 1))
    }
    fn automatic(&self, p: &Position<Discs>) -> Option<Automatic> {
        p.state
            .legal
            .is_empty()
            .then(|| Automatic::Forced(Choice::pass()))
    }
}
