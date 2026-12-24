mod ai;
mod algo;
mod config;
#[cfg(all(feature = "training", not(target_arch = "wasm32")))]
mod generator;
#[cfg(all(feature = "training", not(target_arch = "wasm32")))]
pub(crate) use generator::ConfigGenerator;
mod history;
mod id_set;
mod matcher;
mod movement;
pub(crate) use matcher::ModelMatcher;
mod neural;
mod regions;
mod scoring;
mod utility;
pub(crate) use utility::{pairs, GoScores, GoUtility};
#[cfg(test)]
mod tests;

use crate::{game::*, moves::*, Id, Result};
use algo::GoAlgoState;
use config::Config;
use history::{History, HistoryManager};
use movement::{Legal, Placement};
#[cfg(test)]
use serde_json::json;
use serde_json::Value;

pub struct Go {
    pub info: Info,
    config: std::rc::Rc<Config>,
    history: std::rc::Rc<HistoryManager>,
}

#[derive(serde::Serialize)]
#[cfg_attr(feature = "view-types", derive(ts_rs::TS))]
pub struct GoScoringView<'a> {
    /// Stones removed, indexed first by color and then by capturing seat.
    captures: &'a [Vec<usize>],
    /// Stone number at each owned empty vertex, zero elsewhere.
    territory: Vec<u64>,
}

#[derive(serde::Serialize)]
#[cfg_attr(feature = "view-types", derive(ts_rs::TS))]
pub struct GoView<'a> {
    #[serde(flatten)]
    scoring: GoScoringView<'a>,
    /// Indexed by stone color, independently of the scoring weights.
    counts: Vec<regions::ColorCount>,
    /// Cumulative placements by color and seat, including captured stones.
    placements: &'a [Vec<u64>],
    totals: &'a [u64],
    /// Whether each color has a legal placement anywhere on this turn.
    playable: Vec<bool>,
}

#[derive(Clone)]
pub struct World {
    board: GoAlgoState,
    history: History,
    placements: Vec<Vec<u64>>,
    totals: Vec<u64>,
    captures: Vec<Vec<usize>>,
    pub(crate) passes: usize,
    pub(crate) resigned: Vec<Id>,
}
impl World {
    pub(crate) fn scoring_view(&self, territory: Vec<u64>) -> GoScoringView<'_> {
        GoScoringView {
            captures: &self.captures,
            territory,
        }
    }
    pub(crate) fn fork_history(&mut self) {
        self.history.fork();
    }
    pub fn cells(&self) -> &[u64] {
        self.board.cells()
    }
    pub fn retained_resignations(&self, target: &Self) -> Vec<Id> {
        self.resigned
            .iter()
            .copied()
            .filter(|i| !target.resigned.contains(i))
            .collect()
    }
}
#[derive(Clone)]
pub struct State {
    world: World,
    legal: Legal,
}

impl Go {
    pub fn new(mut raw: Value) -> Result<Self> {
        let board = raw
            .as_object_mut()
            .and_then(|r| r.remove("board"))
            .ok_or("Go needs a board.")?;
        let board = crate::graph::Graph::parse(board)?;
        let config = Config::read(raw, board.len())?;
        Self::on_board(board, config)
    }

    pub(crate) fn alternating(
        board: crate::graph::Graph,
        stones: Vec<String>,
        komi: Vec<f64>,
    ) -> Result<Self> {
        let rules = config::Rules::alternating(board.len(), stones, komi);
        Self::on_board(
            board,
            Config {
                cleg: None,
                program: None,
                rules,
            },
        )
    }

    fn on_board(board: crate::graph::Graph, mut config: Config) -> Result<Self> {
        config.validate(board.len())?;
        let info = config.info(board);
        let history = HistoryManager::new(config.rules.ko_rule);
        Ok(Self {
            config: std::rc::Rc::new(config),
            info,
            history,
        })
    }
    fn rules(&self) -> &config::Rules {
        &self.config.rules
    }
    pub fn start(&self) -> World {
        let n = self.rules().seat_count;
        let m = self.rules().stones.len();
        let board = GoAlgoState::new(&self.info.board, &self.rules().setup);
        World {
            history: self.history.start(&board),
            board,
            placements: vec![vec![0; n]; m],
            totals: vec![0; m],
            captures: vec![vec![0; n]; m],
            passes: 0,
            resigned: vec![],
        }
    }
    pub fn retain_worlds<'a>(&self, worlds: impl Iterator<Item = &'a World>) {
        self.history.after_rollback(worlds.map(|w| &w.history))
    }
    pub(crate) fn record_resignation(&self, world: &mut World, actor: usize) -> Result<()> {
        if actor >= self.rules().seat_count || world.resigned.contains(&actor.into()) {
            return Err("That seat cannot resign.".into());
        }
        world.resigned.push(actor.into());
        Ok(())
    }
    pub fn outcome(&self, world: &World, ply: usize) -> Option<Outcome> {
        let cfg = self.rules();
        let remaining: Vec<_> = (0..cfg.seat_count)
            .filter(|&s| !world.resigned.contains(&s.into()))
            .collect();
        let limited = cfg.max_plies.is_some_and(|n| ply as u64 >= n);
        if !world.resigned.is_empty() && remaining.len() <= 1 {
            Some(Outcome::new(
                Termination::Resignation,
                remaining,
                "Resignation",
            ))
        } else if limited || world.passes >= cfg.turns.len() {
            let scores = self.score(world).seats;
            let best = remaining
                .iter()
                .map(|&i| scores[i])
                .fold(f64::NEG_INFINITY, f64::max);
            let winners = remaining
                .into_iter()
                .filter(|&i| scores[i] == best)
                .collect();
            Some(if limited {
                Outcome::new(Termination::MoveLimit, winners, "Move limit reached")
            } else {
                Outcome::new(Termination::Passes, winners, "All turns passed")
            })
        } else {
            None
        }
    }
    fn position(&self, world: World, ply: usize) -> Position<State> {
        let cfg = self.rules();
        let result = self.outcome(&world, ply);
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
                moves.find(|m| self.info.board.len() + m.color_index() == *color)
            }
            _ => None,
        }
    }
    fn complete_placement(&self, p: &Position<State>, m: &Placement) -> Choice {
        let mut actions = vec![m.site()];
        let turn = &self.rules().turns[p.ply % self.rules().turns.len()];
        if turn.stones.len() > 1 && self.selected(&p.state.legal, &actions).is_none() {
            actions.push(self.info.board.len() + m.color_index());
        }
        self.placement_choice(m, &actions)
    }
    fn placement_choice(&self, m: &Placement, actions: &[usize]) -> Choice {
        let MoveOption { id, label: number } = &self.info.palette[m.color_index()];
        Choice::new(
            actions,
            format!("Color {number} · {}", self.info.board.name(m.site())),
            [("at", vertex(m.site())), ("stone", option(id))],
        )
    }
}
impl Game for Go {
    type State = State;
    fn setup(&self) -> impl serde::Serialize + '_ {
        #[derive(serde::Serialize)]
        struct Setup<'a> {
            rules: crate::graph::OnBoard<'a, &'a Config>,
        }
        Setup {
            rules: crate::graph::OnBoard {
                board: self.info.board.definition(),
                rules: &self.config,
            },
        }
    }
    fn info(&self) -> &Info {
        &self.info
    }
    fn initial(&self) -> Result<Position<State>> {
        Ok(self.position(self.start(), 0))
    }
    fn simulation_root(&self, p: &Position<State>) -> Position<State> {
        let mut root = p.clone();
        root.state.world.fork_history();
        root
    }
    fn after_rollback(&self, retained: &[Position<State>]) {
        self.retain_worlds(retained.iter().map(|p| &p.state.world))
    }
    fn resigned<'p>(&self, p: &'p Position<State>) -> &'p [Id] {
        &p.state.world.resigned
    }
    fn view<'a>(&'a self, p: &'a Position<State>) -> BoardView<'a> {
        let world = &p.state.world;
        let score = self.score(world);
        let mut playable = vec![false; score.counts.len()];
        for placement in &p.state.legal.placements {
            playable[placement.color_index()] = true;
        }
        let details = GoView {
            counts: score.counts,
            placements: &world.placements,
            totals: &world.totals,
            playable,
            scoring: world.scoring_view(score.territory),
        };
        let mut view = BoardView::new(GameView::Go(details), pieces(world.cells(), "stone"));
        view.scores = Some(score.seats);
        view
    }
    fn actions(&self, p: &Position<State>, m: &Move) -> Result<Vec<usize>> {
        let mut a = m.actions(&self.info, &["at", "stone"])?;
        if a.len() == 2 && self.selected(&p.state.legal, &a[..1]).is_some() {
            a.pop();
        }
        Ok(a)
    }
    fn random_move(
        &self,
        p: &Position<State>,
        prefix: &[usize],
        rng: &mut Sampler,
    ) -> Result<Choice> {
        if !prefix.is_empty() {
            return rng.complete(self, p, prefix.to_vec());
        }
        let legal = &p.state.legal;
        if legal.placements.is_empty() {
            return Ok(Choice::pass());
        }
        let m = &legal.placements[rng.index(legal.placements.len())];
        Ok(self.complete_placement(p, m))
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
                    .map(|m| self.info.board.len() + m.color_index())
                    .collect(),
            );
        }
        Draft::default()
    }
    fn play(&self, p: &Position<State>, choice: &Choice) -> Result<Position<State>> {
        let world = &p.state.world;
        let legal = &p.state.legal;
        let next = if choice.selections.is_empty() && legal.pass_allowed {
            self.pass(world, p.ply, world.passes + 1 < self.rules().turns.len())
        } else {
            let m = self
                .selected(legal, &choice.offsets())
                .ok_or("Illegal Go placement.")?;
            self.place(world, p.ply, m, choice.selections.get(1).copied())
        };
        Ok(self.position(next, p.ply + 1))
    }
    fn resign(&self, p: &Position<State>, actor: usize) -> Result<Position<State>> {
        let mut world = p.state.world.clone();
        if p.result.is_some() {
            return Err("That seat cannot resign.".into());
        }
        self.record_resignation(&mut world, actor)?;
        Ok(self.position(world, p.ply))
    }
    fn automatic(&self, p: &Position<State>) -> Option<Automatic> {
        p.state
            .world
            .resigned
            .contains(&p.actor)
            .then(|| Automatic::Forced(Choice::pass()))
    }
    fn retained(&self, previous: &Position<State>, target: &Position<State>) -> Vec<Id> {
        previous
            .state
            .world
            .retained_resignations(&target.state.world)
    }
}
