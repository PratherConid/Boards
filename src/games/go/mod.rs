mod config;
mod history;
mod movement;
mod regions;

use crate::{game::*, moves::*, Result};
use config::Config;
use history::History;
use movement::{Legal, Placement};
use serde_json::{json, Value};
use std::{cell::RefCell, rc::Rc};

pub struct Go {
    pub info: Info,
    config: Config,
}

#[derive(Clone)]
pub struct World {
    history: Rc<History>,
    placements: Vec<Vec<u64>>,
    totals: Vec<u64>,
    captures: Vec<usize>,
    passes: usize,
    resigned: Vec<usize>,
}
impl World {
    pub fn cells(&self) -> &[usize] {
        &self.history.cells
    }
}
#[derive(Clone)]
pub struct State {
    world: World,
    // Discard the potentially large placement list after committing a move.
    legal: RefCell<Option<Rc<Legal>>>,
}

impl Go {
    pub fn new(raw: Value) -> Result<Self> {
        let (config, info) = Config::parse(raw)?;
        Ok(Self { config, info })
    }
    pub fn start(&self) -> World {
        let n = self.config.seats.len();
        let m = self.config.stones.len();
        World {
            history: History::new(self.config.setup.clone(), 0, None),
            placements: vec![vec![0; n]; m],
            totals: vec![0; m],
            captures: vec![0; n],
            passes: 0,
            resigned: vec![],
        }
    }
    fn position(&self, world: World, ply: usize) -> Position<State> {
        let cfg = &self.config;
        let remaining: Vec<_> = (0..cfg.seats.len())
            .filter(|s| !world.resigned.contains(s))
            .collect();
        let limited = cfg.max_plies.is_some_and(|n| ply as u64 >= n);
        let result = if remaining.len() <= 1 {
            Some(Outcome::new("resignation", remaining, "Resignation"))
        } else if limited || world.passes >= cfg.turns.len() {
            let (scores, _) = self.score(&world);
            let best = remaining
                .iter()
                .map(|&i| scores[i])
                .fold(f64::NEG_INFINITY, f64::max);
            let winners = remaining
                .into_iter()
                .filter(|&i| scores[i] == best)
                .collect();
            Some(if limited {
                Outcome::new("move-limit", winners, "Move limit reached")
            } else {
                Outcome::new("passes", winners, "All turns passed")
            })
        } else {
            None
        };
        Position {
            state: State {
                world,
                legal: RefCell::default(),
            },
            actor: cfg.turns[ply % cfg.turns.len()].player,
            ply,
            result,
        }
    }
    fn choices(&self, p: &Position<State>) -> Rc<Legal> {
        p.state
            .legal
            .borrow_mut()
            .get_or_insert_with(|| Rc::new(self.legal(&p.state.world, p.ply, None)))
            .clone()
    }
    fn selected<'a>(&self, legal: &'a Legal, actions: &[usize]) -> Option<&'a Placement> {
        let mut moves = legal
            .placements
            .iter()
            .filter(|m| Some(&m.site) == actions.first());
        match actions {
            [_] => moves.next().filter(|_| moves.next().is_none()),
            [_, color] if moves.clone().nth(1).is_some() => {
                moves.find(|m| self.info.board.len() + m.stone - 1 == *color)
            }
            _ => None,
        }
    }
}
impl Game for Go {
    type State = State;
    fn info(&self) -> &Info {
        &self.info
    }
    fn initial(&self) -> Position<State> {
        self.position(self.start(), 0)
    }
    fn view(&self, p: &Position<State>) -> Value {
        let world = &p.state.world;
        let mut pieces = pieces(world.cells(), "stone");
        for (piece, &stone) in pieces.iter_mut().zip(world.cells()) {
            if stone != 0 {
                piece["label"] = json!(self.config.stones[stone - 1].name)
            }
        }
        let mut v = p.view(pieces);
        let (scores, territory) = self.score(world);
        v["scores"] = json!(scores);
        v["territory"] = json!(territory);
        v["captures"] = json!(world.captures);
        v["resigned"] = json!(world.resigned);
        v
    }
    fn actions(&self, p: &Position<State>, m: &Move) -> Result<Vec<usize>> {
        let mut a = m.actions(&self.info, &["at", "stone"])?;
        if a.len() == 2 && self.selected(&self.choices(p), &a[..1]).is_some() {
            a.pop();
        }
        Ok(a)
    }
    fn draft(&self, p: &Position<State>, a: &[usize]) -> Draft {
        let legal = self.choices(p);
        if a.is_empty() {
            let mut seen = vec![false; self.info.board.len()];
            let mut draft = Draft::next(
                legal
                    .placements
                    .iter()
                    .map(|m| m.site)
                    .filter(|&i| !std::mem::replace(&mut seen[i], true))
                    .collect(),
            );
            if !self.config.forced_pass_only || draft.next.is_empty() {
                draft.complete = Some(Choice::pass())
            }
            return draft;
        }
        if let Some(m) = self.selected(&legal, a) {
            let (id, name) = &self.info.palette[m.stone - 1];
            return Draft::done(Choice::new(
                a,
                format!("{} {}", name, self.info.board.name(m.site)),
                [("at", vertex(m.site)), ("stone", option(id))],
            ));
        }
        if let &[site] = a {
            return Draft::next(
                legal
                    .placements
                    .iter()
                    .filter(|m| m.site == site)
                    .map(|m| self.info.board.len() + m.stone - 1)
                    .collect(),
            );
        }
        Draft::default()
    }
    fn play(&self, p: &Position<State>, choice: &Choice) -> Result<Position<State>> {
        let world = &p.state.world;
        let legal = self.choices(p);
        p.state.legal.take();
        let pass = if world.passes + 1 < self.config.turns.len() {
            &legal.pass_captures[..]
        } else {
            &[]
        };
        Ok(self.position(
            self.advance(
                world,
                p.ply,
                self.selected(&legal, &choice.selections),
                pass,
            ),
            p.ply + 1,
        ))
    }
    fn resign(&self, p: &Position<State>, actor: usize) -> Result<Position<State>> {
        let mut world = p.state.world.clone();
        if p.result.is_some() || actor >= self.info.seats.len() || world.resigned.contains(&actor) {
            return Err("That seat cannot resign.".into());
        }
        world.resigned.push(actor);
        Ok(self.position(world, p.ply))
    }
    fn forced(&self, p: &Position<State>) -> Option<Move> {
        (p.result.is_none() && p.state.world.resigned.contains(&p.actor)).then(Move::default)
    }
    fn retained(&self, previous: &Position<State>, target: &Position<State>) -> Vec<usize> {
        previous
            .state
            .world
            .resigned
            .iter()
            .copied()
            .filter(|i| !target.state.world.resigned.contains(i))
            .collect()
    }
}
