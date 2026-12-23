mod ai;
#[cfg(all(feature = "training", not(target_arch = "wasm32")))]
pub(crate) mod generator;
mod movement;
use crate::{game::*, graph::Grid, moves::*, Result};
use movement::Options;
use serde::Deserialize;
use serde_json::Value;
use std::rc::Rc;

#[derive(Clone, Copy, PartialEq, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "lowercase")]
enum Variant {
    English,
    International,
}

pub struct Checkers {
    info: Info,
    grid: Grid,
    variant: Variant,
    setup: Vec<i8>,
    actor: crate::Id,
}
#[derive(Clone)]
pub struct State {
    cells: Vec<i8>,
    options: Options,
    quiet: usize,
    history: Vec<Rc<[i8]>>,
    deadline: Option<usize>,
}

impl Checkers {
    fn international(&self) -> bool {
        self.variant == Variant::International
    }

    pub fn new(mut config: Value) -> Result<Self> {
        let variant = config
            .get("variant")
            .map(Variant::deserialize)
            .transpose()
            .map_err(|_| "Unknown checkers variant.")?;
        let dimensions = Grid::dimensions(config.get("dimensions"))?;
        let side = config
            .get("side")
            .map(|v| i8::deserialize(v).map_err(|_| "Invalid checkers position."))
            .transpose()?;
        let setup = serde_json::from_value(config["setup"].take())
            .map_err(|_| "Invalid checkers position.")?;
        Self::from_options(variant, dimensions, side, setup)
    }

    fn from_options(
        variant: Option<Variant>,
        dimensions: Option<Grid>,
        side: Option<i8>,
        setup: Option<Vec<i8>>,
    ) -> Result<Self> {
        let variant = variant.unwrap_or(Variant::English);
        let international = variant == Variant::International;
        let grid = dimensions
            .unwrap_or_else(|| Grid::square(if international { 10 } else { 8 }))
            .check(3)?;
        let board = grid.graph()?.lowercase();
        let Grid { width, height } = grid;
        let playable = |i: usize| (i % width + i / width).is_multiple_of(2);
        let invalid = "Invalid checkers position.";
        let actor = match side.unwrap_or(1) {
            1 => 0,
            -1 => 1,
            _ => return Err(invalid.into()),
        };
        let setup = if let Some(cells) = setup {
            if cells.len() != grid.len()
                || cells
                    .iter()
                    .enumerate()
                    .any(|(i, &n)| !(-2..=2).contains(&n) || (n != 0 && !playable(i)))
            {
                return Err(invalid.into());
            }
            cells
        } else {
            let home = ((height - 2) / 2).max(1);
            let mut cells: Vec<i8> = (0..grid.len())
                .map(|i| {
                    if !playable(i) {
                        0
                    } else if i / width < home {
                        1
                    } else if i / width >= height - home {
                        -1
                    } else {
                        0
                    }
                })
                .collect();
            if width % 2 == 1 && height % 2 == 0 && home % 2 == 1 {
                cells[0] = 0
            }
            cells
        };
        let title = if international {
            "International draughts"
        } else {
            "Checkers"
        };
        let mut info = Info::new(GameId::Checkers, title, board);
        info.seats = if international {
            vec!["White".into(), "Black".into()]
        } else {
            vec!["Red".into(), "White".into()]
        };
        info.colors = if international {
            vec!["#fff8e4".into(), "#282929".into()]
        } else {
            vec!["#a5403b".into(), "#fff8e4".into()]
        };
        info.features.preview = true;
        info.features.draw = true;
        Ok(Self {
            info,
            grid,
            variant,
            setup,
            actor: actor.into(),
        })
    }
    fn deadline(&self, cells: &[i8], ply: usize, earlier: Option<usize>) -> Option<usize> {
        if !self.international() {
            return None;
        }
        let white = cells.iter().filter(|&&n| n > 0).count();
        let black = cells.iter().filter(|&&n| n < 0).count();
        if white.min(black) != 1
            || white.max(black) > 3
            || !cells.contains(&2)
            || !cells.contains(&-2)
        {
            return earlier;
        }
        Some(
            earlier
                .unwrap_or(usize::MAX)
                .min(ply + if white.max(black) == 3 { 32 } else { 10 }),
        )
    }
    fn position(
        &self,
        cells: Vec<i8>,
        actor: usize,
        ply: usize,
        previous: Option<&State>,
        progress: bool,
    ) -> Position<State> {
        let quiet = if progress {
            0
        } else {
            previous.map_or(0, |s| s.quiet + 1)
        };
        let deadline = self.deadline(&cells, ply, previous.and_then(|s| s.deadline));
        let options = self.options(&cells, actor);
        // Captures and forward man moves are irreversible. Only king moves can repeat.
        let mut history = previous
            .filter(|_| !progress)
            .map_or_else(Vec::new, |s| s.history.clone());
        let result = if options.starts.is_empty() {
            Some(Outcome::new(
                Termination::NoMoves,
                vec![1 - actor],
                "No legal moves",
            ))
        } else if quiet >= if self.international() { 50 } else { 80 } {
            Some(Outcome::new(
                Termination::MoveLimit,
                vec![],
                if self.international() {
                    "Twenty-five king moves per player without a capture"
                } else {
                    "Forty moves per player without progress"
                },
            ))
        } else if deadline.is_some_and(|n| ply >= n) {
            Some(Outcome::new(
                Termination::MoveLimit,
                vec![],
                "Endgame move limit reached",
            ))
        } else if history
            .iter()
            .rev()
            .skip(1)
            .step_by(2)
            .filter(|h| h.as_ref() == cells.as_slice())
            .count()
            >= 2
        {
            Some(Outcome::new(
                Termination::Repetition,
                vec![],
                "Threefold repetition",
            ))
        } else {
            None
        };
        history.push(Rc::from(cells.as_slice()));
        Position {
            state: State {
                cells,
                options,
                history,
                quiet,
                deadline,
            },
            actor: actor.into(),
            ply,
            result,
        }
    }
}
fn render(cells: &[i8], targets: &[usize]) -> PieceViews<'static> {
    cells
        .iter()
        .enumerate()
        .map(|(i, &n)| {
            if n == 0 {
                return None;
            }
            let kind = if n.abs() == 1 { "disc" } else { "king-disc" };
            Some(PieceView {
                capture_target: targets.contains(&i).then_some(true),
                ..PieceView::new(kind, usize::from(n < 0))
            })
        })
        .collect()
}
impl Game for Checkers {
    type State = State;
    fn setup(&self) -> impl serde::Serialize + '_ {
        #[derive(serde::Serialize)]
        struct Setup<'a> {
            variant: Variant,
            dimensions: Grid,
            setup: &'a [i8],
            side: i8,
        }
        Setup {
            variant: self.variant,
            dimensions: self.grid,
            setup: &self.setup,
            side: if self.actor.index() == 0 { 1 } else { -1 },
        }
    }
    fn info(&self) -> &Info {
        &self.info
    }
    fn initial(&self) -> Result<Position<State>> {
        Ok(self.position(self.setup.clone(), self.actor.index(), 0, None, true))
    }
    fn view<'a>(&'a self, p: &'a Position<State>) -> BoardView<'a> {
        BoardView::new(GameView::Checkers, render(&p.state.cells, &[]))
    }
    fn fields(&self) -> &[&str] {
        &["squares"]
    }
    fn preview<'a>(&'a self, p: &'a Position<State>, a: &[usize]) -> Option<PieceViews<'a>> {
        if p.result.is_some() || (!p.state.options.capture && a.len() == 1) {
            return None;
        }
        let trail = self.follow(&p.state.cells, &p.state.options, a)?;
        Some(render(&trail.cells, &trail.targets))
    }
    fn random_move(
        &self,
        p: &Position<State>,
        prefix: &[usize],
        rng: &mut Sampler,
    ) -> Result<Choice> {
        // A complete jump sequence is one move, regardless of how often it branched.
        let mut pending = vec![prefix.to_vec()];
        rng.choose(std::iter::from_fn(|| {
            while let Some(path) = pending.pop() {
                let draft = self.draft(p, &path);
                if let Some(choice) = draft.complete {
                    return Some(choice);
                }
                for to in draft.next {
                    let mut next = path.clone();
                    next.push(to);
                    pending.push(next);
                }
            }
            None
        }))
    }
    fn draft(&self, p: &Position<State>, a: &[usize]) -> Draft {
        let opts = &p.state.options;
        if a.is_empty() {
            return Draft::next(crate::Id::offsets(&opts.starts));
        }
        let Some(t) = self.follow(&p.state.cells, opts, a) else {
            return Draft::default();
        };
        if !t.next.is_empty() {
            return Draft::next(t.next);
        }
        let label = a
            .iter()
            .map(|&i| self.info.board.name(i))
            .collect::<Vec<_>>()
            .join(if opts.capture { "×" } else { "–" });
        Draft::done(Choice::new(a, label, [("squares", vertices(a))]))
    }
    fn play(&self, p: &Position<State>, c: &Choice) -> Result<Position<State>> {
        let s = &p.state;
        let t = self
            .follow(&s.cells, &s.options, &c.offsets())
            .ok_or("Invalid capture path.")?;
        let progress = s.options.capture || s.cells[c.selections[0].index()].abs() == 1;
        Ok(self.position(t.cells, 1 - p.actor.index(), p.ply + 1, Some(s), progress))
    }
}
