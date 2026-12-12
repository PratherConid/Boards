mod algo;
mod config;
mod history;
mod id_set;
mod movement;
mod regions;
#[cfg(test)]
mod tests;

use crate::{game::*, moves::*, Result};
use algo::GoAlgoState;
use config::Config;
use history::{History, HistoryManager};
use movement::{Legal, Placement};
use serde_json::{json, Value};

pub struct Go {
    pub info: Info,
    config: Config,
    history: HistoryManager,
}

#[derive(Clone)]
pub struct World {
    board: GoAlgoState,
    history: History,
    placements: Vec<Vec<u64>>,
    totals: Vec<u64>,
    captures: Vec<usize>,
    passes: usize,
    resigned: Vec<usize>,
}
impl World {
    pub fn cells(&self) -> &[usize] {
        self.board.cells()
    }
}
#[derive(Clone)]
pub struct State {
    world: World,
    legal: Legal,
}

impl Go {
    pub fn new(raw: Value) -> Result<Self> {
        let (config, info) = Config::parse(raw)?;
        let history = HistoryManager::new(config.ko_rule);
        Ok(Self {
            config,
            info,
            history,
        })
    }
    pub fn start(&self) -> World {
        let n = self.config.seats.len();
        let m = self.config.stones.len();
        let board = GoAlgoState::new(&self.info.board, &self.config.setup);
        World {
            history: self.history.record(&board, 0, None),
            board,
            placements: vec![vec![0; n]; m],
            totals: vec![0; m],
            captures: vec![0; n],
            passes: 0,
            resigned: vec![],
        }
    }
    pub fn retain_worlds<'a>(&self, worlds: impl Iterator<Item = &'a World>) {
        self.history.after_rollback(worlds.map(|w| &w.history))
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
        let legal = if result.is_some() {
            Legal::default()
        } else {
            self.legal(&world, ply)
        };
        Position {
            state: State { world, legal },
            actor: cfg.turns[ply % cfg.turns.len()].player,
            ply,
            result,
        }
    }
    fn selected<'a>(&self, legal: &'a Legal, actions: &[usize]) -> Option<&'a Placement> {
        let &site = actions.first()?;
        let mut moves = legal.placements.iter().filter(|m| m.site() == site);
        match actions {
            [_] => moves.next().filter(|_| moves.next().is_none()),
            [_, color] if moves.clone().nth(1).is_some() => {
                moves.find(|m| self.info.board.len() + m.stone() - 1 == *color)
            }
            _ => None,
        }
    }
    fn placement_choice(&self, m: &Placement, actions: &[usize]) -> Choice {
        let (id, name) = &self.info.palette[m.stone() - 1];
        Choice::new(
            actions,
            format!("{} {}", name, self.info.board.name(m.site())),
            [("at", vertex(m.site())), ("stone", option(id))],
        )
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
    fn after_rollback(&self, retained: &[Position<State>]) {
        self.retain_worlds(retained.iter().map(|p| &p.state.world))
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
        if a.len() == 2 && self.selected(&p.state.legal, &a[..1]).is_some() {
            a.pop();
        }
        Ok(a)
    }
    fn random_move(&self, p: &Position<State>, rng: &mut Sampler) -> Result<Choice> {
        let legal = &p.state.legal;
        if legal.placements.is_empty() {
            return Ok(Choice::pass());
        }
        let m = &legal.placements[rng.index(legal.placements.len())];
        let mut actions = vec![m.site()];
        let turn = &self.config.turns[p.ply % self.config.turns.len()];
        if turn.stones.len() > 1 && self.selected(legal, &actions).is_none() {
            actions.push(self.info.board.len() + m.stone() - 1);
        }
        Ok(self.placement_choice(m, &actions))
    }
    fn draft(&self, p: &Position<State>, a: &[usize]) -> Draft {
        let legal = &p.state.legal;
        if a.is_empty() {
            let mut seen = vec![false; self.info.board.len()];
            let mut draft = Draft::next(
                legal
                    .placements
                    .iter()
                    .map(|m| m.site())
                    .filter(|&i| !std::mem::replace(&mut seen[i], true))
                    .collect(),
            );
            if legal.pass_allowed {
                draft.complete = Some(Choice::pass())
            }
            return draft;
        }
        if let Some(m) = self.selected(legal, a) {
            return Draft::done(self.placement_choice(m, a));
        }
        if let &[site] = a {
            return Draft::next(
                legal
                    .placements
                    .iter()
                    .filter(|m| m.site() == site)
                    .map(|m| self.info.board.len() + m.stone() - 1)
                    .collect(),
            );
        }
        Draft::default()
    }
    fn play(&self, p: &Position<State>, choice: &Choice) -> Result<Position<State>> {
        let world = &p.state.world;
        let legal = &p.state.legal;
        let next = if choice.selections.is_empty() && legal.pass_allowed {
            self.pass(world, p.ply, world.passes + 1 < self.config.turns.len())
        } else {
            let m = self
                .selected(legal, &choice.selections)
                .ok_or("Illegal Go placement.")?;
            self.place(world, p.ply, m).0
        };
        Ok(self.position(next, p.ply + 1))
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
