mod ai;
use crate::{game::*, graph::Grid, moves::*, Result};
use serde_json::{json, Value};
pub struct Gomoku {
    info: Info,
    grid: Grid,
    freestyle: bool,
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

impl Gomoku {
    pub fn new(config: &Value) -> Result<Self> {
        let variant = config["variant"]
            .as_str()
            .filter(|v| matches!(*v, "freestyle" | "exact" | "swap2"))
            .ok_or("Choose a Gomoku variant.")?;
        let grid = Grid::square_from_size(&config["size"])?;
        if variant == "swap2" && grid.width == 1 {
            return Err("The Swap2 opening needs three distinct intersections.".into());
        }
        let target = config["winLength"]
            .as_u64()
            .filter(|n| (1..=9007199254740991).contains(n))
            .ok_or("Stones in a row to win must be a positive integer.")?;
        let freestyle = variant == "freestyle";
        let mut info = Info::new("gomoku", "Gomoku", grid.graph()?);
        if variant == "swap2" {
            info.title.push_str(" · Swap2");
            info.seats = vec!["Player 1".into(), "Player 2".into()];
            info.palette = [
                ("black", "Play Black"),
                ("white", "Play White"),
                ("extend", "Add two stones"),
            ]
            .map(|(k, v)| (k.into(), v.into()))
            .into();
        }
        info.title += &format!(
            " · {} {target} in a row",
            if freestyle { "At least" } else { "Exactly" }
        );
        info.colors = vec!["#282929".into(), "#f9f5e8".into()];
        Ok(Self {
            info,
            grid,
            freestyle,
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
        length == self.target || (self.freestyle && length > self.target)
    }
    fn line(&self, cells: &[u64], i: usize) -> bool {
        self.runs(cells, i, cells[i])
            .into_iter()
            .any(|n| self.wins(n))
    }
    fn win(&self, actor: usize) -> Outcome {
        Outcome::new("goal", vec![actor], format!("{} in a row", self.target))
    }
}
impl Game for Gomoku {
    type State = State;
    fn info(&self) -> &Info {
        &self.info
    }
    fn initial(&self) -> Result<Position<State>> {
        let normal = self.info.palette.is_empty();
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
    fn view(&self, p: &Position<State>) -> Value {
        let mut v = p.view(stones(&p.state.cells, &["Black", "White"]));
        v["seatColors"] = p
            .state
            .black
            .map_or_else(|| json!([-1, -1]), |b| json!([b, 1 - b.index()]));
        v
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
                let (id, label) = &self.info.palette[a[0] - n];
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
                next.result = Some(Outcome::new("board-full", vec![], "Board is full"))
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
