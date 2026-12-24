//! Board, transition and scoring state shared by Go and Quantum Go.
//! Each game owns its configuration, serialization and move interface.
use super::{config::Rules, GoAlgoState, HistoryManager, World};
use crate::{
    game::{Info, Outcome, Termination},
    graph::Graph,
    Result,
};
use std::rc::Rc;

pub(crate) struct GoCore {
    pub info: Info,
    pub(super) rules: Rc<Rules>,
    pub(super) history: Rc<HistoryManager>,
}

impl GoCore {
    pub(super) fn new(board: Graph, mut rules: Rules) -> Result<Self> {
        rules.validate(board.len())?;
        Ok(Self {
            info: rules.info(board),
            history: HistoryManager::new(rules.ko_rule),
            rules: Rc::new(rules),
        })
    }

    pub(crate) fn alternating(board: Graph, stones: Vec<String>, komi: Vec<f64>) -> Result<Self> {
        let rules = Rules::alternating(board.len(), stones, komi);
        Self::new(board, rules)
    }

    pub(crate) fn start(&self) -> World {
        let n = self.rules.counts.seats;
        let m = self.rules.counts.colors;
        let board = GoAlgoState::new(&self.info.board, &self.rules.setup);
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
    pub(crate) fn retain_worlds<'a>(&self, worlds: impl Iterator<Item = &'a World>) {
        self.history.after_rollback(worlds.map(|w| &w.history))
    }
    pub(crate) fn record_resignation(&self, world: &mut World, actor: usize) -> Result<()> {
        if actor >= self.rules.counts.seats || world.resigned.contains(&actor.into()) {
            return Err("That seat cannot resign.".into());
        }
        world.resigned.push(actor.into());
        Ok(())
    }
    pub(crate) fn outcome(&self, world: &World, ply: usize) -> Option<Outcome> {
        let cfg = self.rules.as_ref();
        let remaining: Vec<_> = (0..cfg.counts.seats)
            .filter(|&s| !world.resigned.contains(&s.into()))
            .collect();
        let limited = cfg.max_plies.is_some_and(|n| ply as u64 >= n);
        if !world.resigned.is_empty() && remaining.len() <= 1 {
            Some(Outcome::new(
                Termination::Resignation,
                remaining,
                "Resignation",
            ))
        } else if limited || world.passes >= cfg.counts.turns {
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
}
