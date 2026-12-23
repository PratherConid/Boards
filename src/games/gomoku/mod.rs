mod ai;
#[cfg(all(feature = "training", not(target_arch = "wasm32")))]
pub(crate) mod generator;
use crate::{game::*, graph::Grid, moves::*, Result};
use serde::Deserialize;
use serde_json::Value;
#[derive(Clone, Copy, PartialEq, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "lowercase")]
enum Variant {
    Freestyle,
    Exact,
    Swap2,
}

pub struct Gomoku {
    info: Info,
    grid: Grid,
    variant: Variant,
    target: u64,
}
#[derive(Clone, Copy, PartialEq)]
enum Phase {
    Place,
    Respond,
    Choose,
    Play,
}
#[derive(Clone)]
pub struct State {
    cells: Vec<u64>,
    phase: Phase,
    black: Option<crate::Id>,
    opening_winner: Option<u64>,
}

fn valid_target(n: u64) -> bool {
    (1..=9007199254740991).contains(&n)
}

impl Gomoku {
    pub fn new(config: &Value) -> Result<Self> {
        let variant = config
            .get("variant")
            .map(Variant::deserialize)
            .transpose()
            .map_err(|_| "Choose a Gomoku variant.")?;
        let size = Grid::read_size(config.get("size"))?;
        let target = config
            .get("winLength")
            .map(|v| {
                v.as_u64()
                    .ok_or("Stones in a row to win must be a positive integer.")
            })
            .transpose()?;
        Self::from_options(size, variant, target)
    }

    fn from_options(
        size: Option<usize>,
        variant: Option<Variant>,
        target: Option<u64>,
    ) -> Result<Self> {
        let grid = Grid::square(size.unwrap_or(15));
        let variant = variant.unwrap_or(Variant::Freestyle);
        if variant == Variant::Swap2 && grid.width == 1 {
            return Err("The Swap2 opening needs three distinct intersections.".into());
        }
        let target = target.unwrap_or(5);
        if !valid_target(target) {
            return Err("Stones in a row to win must be a positive integer.".into());
        }
        let mut info = Info::new(GameId::Gomoku, "Gomoku", grid.graph()?);
        if variant == Variant::Swap2 {
            info.title.push_str(" · Swap2");
            info.seats = vec!["Player 1".into(), "Player 2".into()];
            info.palette = [
                ("black", "Play Black"),
                ("white", "Play White"),
                ("extend", "Add two stones"),
            ]
            .map(|(id, label)| MoveOption::new(id, label))
            .into();
        }
        info.title += &format!(
            " · {} {target} in a row",
            if variant == Variant::Freestyle {
                "At least"
            } else {
                "Exactly"
            }
        );
        info.colors = vec!["#282929".into(), "#f9f5e8".into()];
        Ok(Self {
            info,
            grid,
            variant,
            target,
        })
    }
    fn runs(&self, cells: &[u64], i: usize, color: u64) -> [u64; 4] {
        [(1, 0), (0, 1), (1, 1), (1, -1)].map(|(x, y)| {
            let mut length = 1;
            for d in [(x, y), (-x, -y)] {
                let mut cursor = i;
                while let Some(j) = self.grid.step(cursor, d).filter(|&j| cells[j] == color) {
                    length += 1;
                    cursor = j;
                }
            }
            length
        })
    }
    fn wins(&self, length: u64) -> bool {
        length == self.target || (self.variant == Variant::Freestyle && length > self.target)
    }
    fn line(&self, cells: &[u64], i: usize) -> bool {
        self.runs(cells, i, cells[i])
            .into_iter()
            .any(|n| self.wins(n))
    }
    fn win(&self, actor: usize) -> Outcome {
        Outcome::new(
            Termination::Goal,
            vec![actor],
            format!("{} in a row", self.target),
        )
    }
}
impl Game for Gomoku {
    type State = State;
    fn setup(&self) -> impl serde::Serialize {
        #[derive(serde::Serialize)]
        #[serde(rename_all = "camelCase")]
        struct Setup {
            variant: Variant,
            size: usize,
            win_length: u64,
        }
        Setup {
            variant: self.variant,
            size: self.grid.width,
            win_length: self.target,
        }
    }
    fn info(&self) -> &Info {
        &self.info
    }
    fn initial(&self) -> Result<Position<State>> {
        let normal = self.variant != Variant::Swap2;
        Ok(Position::new(
            State {
                cells: vec![0; self.grid.len()],
                phase: if normal { Phase::Play } else { Phase::Place },
                black: normal.then_some(0.into()),
                opening_winner: None,
            },
            0,
            0,
        ))
    }
    fn view<'a>(&'a self, p: &'a Position<State>) -> BoardView<'a> {
        let mut view = BoardView::new(
            GameView::Gomoku,
            stones(&p.state.cells, &["Black", "White"]),
        );
        view.seat_colors = Some(match p.state.black {
            Some(black) => {
                let black = black.index() as i64;
                vec![black, 1 - black]
            }
            None => vec![-1, -1],
        });
        view
    }
    fn fields(&self) -> &[&str] {
        &["at", "color", "choice", "opening"]
    }
    fn random_move(
        &self,
        p: &Position<State>,
        prefix: &[usize],
        rng: &mut Sampler,
    ) -> Result<Choice> {
        let mut prefix = prefix.to_vec();
        if prefix.is_empty() && p.state.phase == Phase::Respond {
            // Swap2 offers two color choices and one extension per ordered pair.
            let empty = p.state.cells.iter().filter(|&&cell| cell == 0).count();
            let choices = 2 + empty as u64 * empty.saturating_sub(1) as u64;
            prefix.push(p.state.cells.len() + rng.index_u64(choices).min(2) as usize);
        }
        rng.complete(self, p, prefix)
    }
    fn draft(&self, p: &Position<State>, a: &[usize]) -> Draft {
        let phase = p.state.phase;
        let cells = &p.state.cells;
        let n = cells.len();
        let empty = || (0..n).filter(|&i| cells[i] == 0);
        if phase == Phase::Play {
            return match *a {
                [] => Draft::next(empty().collect()),
                [i] if cells.get(i) == Some(&0) => {
                    Draft::done(Choice::at(i, self.info.board.name(i)))
                }
                _ => Draft::default(),
            };
        }
        let start = phase == Phase::Place;
        if !start {
            if a.is_empty() {
                return Draft::next(if phase == Phase::Respond && empty().count() >= 2 {
                    vec![n, n + 1, n + 2]
                } else {
                    vec![n, n + 1]
                });
            }
            if a.len() == 1 && (n..=n + 1).contains(&a[0]) {
                let MoveOption { id, label } = &self.info.palette[a[0] - n];
                return Draft::done(Choice::new(a, label, [("color", option(id))]));
            }
            if phase != Phase::Respond || a[0] != n + 2 {
                return Draft::default();
            }
        }
        let selected = if start { a } else { &a[1..] };
        if a.len() > 3
            || selected
                .iter()
                .enumerate()
                .any(|(i, v)| cells.get(*v) != Some(&0) || selected[..i].contains(v))
        {
            return Draft::default();
        }
        if a.len() == 3 {
            return Draft::done(if start {
                Choice::new(a, "Swap2 opening", [("opening", vertices(selected))])
            } else {
                Choice::new(
                    a,
                    "Swap2 extension",
                    [
                        ("choice", option("extend")),
                        ("opening", vertices(selected)),
                    ],
                )
            });
        }
        Draft::next(empty().filter(|i| !selected.contains(i)).collect())
    }
    fn play(&self, p: &Position<State>, c: &Choice) -> Result<Position<State>> {
        let mut next = Position::new(p.state.clone(), 1 - p.actor.index(), p.ply + 1);
        let s = &mut next.state;
        let a = c.offsets();
        if s.phase == Phase::Play {
            let i = a[0];
            s.cells[i] = if Some(p.actor) == s.black { 1 } else { 2 };
            if self.line(&s.cells, i) {
                next.result = Some(self.win(p.actor.index()))
            } else if !s.cells.contains(&0) {
                next.result = Some(Outcome::new(
                    Termination::BoardFull,
                    vec![],
                    "Board is full",
                ))
            }
        } else if a.len() == 1 {
            let black = if a[0] == self.grid.len() {
                p.actor.index()
            } else {
                1 - p.actor.index()
            };
            s.black = Some(black.into());
            s.phase = Phase::Play;
            next.actor = (1 - black).into();
            if let Some(w) = s.opening_winner {
                next.result = Some(self.win(if w == 1 { black } else { 1 - black }))
            }
        } else {
            let opening = s.phase == Phase::Place;
            for (&i, color) in a.iter().zip([1, 2, 1]).skip(usize::from(!opening)) {
                s.cells[i] = color;
                if s.opening_winner.is_none() && self.line(&s.cells, i) {
                    s.opening_winner = Some(color)
                }
            }
            s.phase = if opening {
                Phase::Respond
            } else {
                Phase::Choose
            };
        }
        Ok(next)
    }
}
