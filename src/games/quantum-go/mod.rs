mod ai;
mod input;
mod setup;
mod turn;
mod view;

use crate::{
    game::*,
    go::{Go, World},
    moves::*,
    Result,
};
use serde_json::{json, Value};
use setup::{FailedPlacement, ResolutionOrder};
use std::rc::Rc;
use turn::{Group, Turn};

pub struct Quantum {
    go: Go,
    group_sizes: Vec<usize>,
    random: bool,
    resolve_same_color: bool,
    touch_autocollapse: bool,
    order: ResolutionOrder,
    failure_rule: FailedPlacement,
}

#[derive(Clone)]
pub struct State {
    // The last completed board remains available if the attempted move fails.
    world: World,
    groups: Rc<[Group]>,
    pending: Option<Turn>,
    failure: Option<&'static str>,
    // Consecutive rejected placements on this ply, including attempts that
    // required several resolution events. A committed placement or pass resets it.
    retries: usize,
}

impl State {
    fn active(&self) -> Option<&Group> {
        self.pending.as_ref()?.active()
    }
}

#[cfg(all(feature = "training", not(target_arch = "wasm32")))]
pub(crate) fn generated(setup: crate::generated::Generated) -> (Value, Value) {
    setup.flat("quantum-go")
}

impl Quantum {
    fn relevant_stone(&self, actor: crate::Id, color: u64) -> bool {
        color != 0 && (self.resolve_same_color || color != actor.value() + 1)
    }

    fn automatic(&self, p: &Position<State>) -> bool {
        p.result.is_none()
            && p.state.active().is_some()
            && (self.random || p.state.world.resigned.contains(&p.actor))
    }

    fn completed(&self, state: State, ply: usize) -> Position<State> {
        let mut next = Position::new(state, ply % self.info().seats.len(), ply);
        next.result = self.go.outcome(&next.state.world, ply);
        next
    }

    fn pass(&self, state: &State, ply: usize, failure: Option<&'static str>) -> Position<State> {
        self.completed(
            State {
                world: self.go.pass(&state.world, ply, false),
                groups: state.groups.clone(),
                pending: None,
                failure,
                retries: 0,
            },
            ply + 1,
        )
    }

    // Intermediate choices share the placement's ply. Only the completed turn
    // changes the Go history, checks liberties and advances to the next regular seat.
    fn advance(&self, state: &State, mut turn: Turn, ply: usize) -> Position<State> {
        if let Some(group) = turn.active() {
            let owner = group.owner.index();
            return Position::new(
                State {
                    world: state.world.clone(),
                    groups: state.groups.clone(),
                    pending: Some(turn),
                    failure: None,
                    retries: state.retries,
                },
                owner,
                ply,
            );
        }
        let previous_ply = ply - 1;
        let settled = self
            .go
            .settle_sites(&state.world, previous_ply, &turn.cells);
        let (world, failure) = match (settled, self.failure_rule) {
            (Ok(world), _) => (world, None),
            (Err(reason), FailedPlacement::Retry) => {
                // The last resolver may be another player. Restore the placer
                // from the previous ply without committing a pass or history entry.
                return self.completed(
                    State {
                        world: state.world.clone(),
                        groups: state.groups.clone(),
                        pending: None,
                        failure: Some(reason),
                        retries: state.retries + 1,
                    },
                    previous_ply,
                );
            }
            (Err(reason), FailedPlacement::Restore) => {
                return self.pass(state, previous_ply, Some(reason));
            }
            (Err(reason), FailedPlacement::KeepResolutions) => {
                // The working cells still precede captures. Only resolutions of
                // older groups survive this pass, never the attempted placement.
                turn.discard_placement();
                (
                    self.go
                        .pass_after_removals(&state.world, previous_ply, &turn.cells),
                    Some(reason),
                )
            }
        };
        // A Go string can be captured through a connected ordinary stone
        // without the placement touching every entangled group in the string.
        turn.groups.retain_mut(|group| {
            group
                .sites
                .retain(|&site| world.cells()[site.index()] == group.owner.value() + 1);
            group.sites.len() > 1
        });
        self.completed(
            State {
                world,
                groups: turn.groups.into(),
                pending: None,
                failure,
                retries: 0,
            },
            ply,
        )
    }

    fn keep(&self, p: &Position<State>, site: usize) -> Result<Position<State>> {
        let mut turn = p
            .state
            .pending
            .clone()
            .ok_or("No group needs resolution.")?;
        turn.keep(self, site)?;
        Ok(self.advance(&p.state, turn, p.ply))
    }
}

impl Game for Quantum {
    type State = State;

    #[cfg(all(feature = "training", not(target_arch = "wasm32")))]
    fn resolved_setup(&self, _: &Value) -> Value {
        let mut config = self.info().resolved.clone().expect("Quantum Go setup");
        config["board"] = self.info().record_board();
        config
    }
    fn info(&self) -> &Info {
        &self.go.info
    }
    fn initial(&self) -> Result<Position<State>> {
        Ok(Position::new(
            State {
                world: self.go.start(),
                groups: Rc::from([]),
                pending: None,
                failure: None,
                retries: 0,
            },
            0,
            0,
        ))
    }

    fn simulation_root(&self, p: &Position<State>) -> Position<State> {
        let mut root = p.clone();
        root.state.world.fork_history();
        root
    }
    fn after_rollback(&self, retained: &[Position<State>]) {
        self.go
            .retain_worlds(retained.iter().map(|p| &p.state.world))
    }
    fn fields(&self) -> &[&str] {
        &["sites", "keep"]
    }
    fn draft(&self, p: &Position<State>, a: &[usize]) -> Draft {
        self.choices(p, a)
    }
    fn random_move(
        &self,
        p: &Position<State>,
        prefix: &[usize],
        rng: &mut Sampler,
    ) -> Result<Choice> {
        self.sample(p, prefix, rng)
    }
    fn actor(&self, p: &Position<State>) -> Option<crate::Id> {
        (p.result.is_none() && !self.automatic(p)).then_some(p.actor)
    }
    fn view(&self, p: &Position<State>) -> Value {
        self.describe(p)
    }

    fn play(&self, p: &Position<State>, choice: &Choice) -> Result<Position<State>> {
        match choice.offsets().as_slice() {
            [] => Ok(self.pass(&p.state, p.ply, None)),
            &[site] if p.state.active().is_some() => self.keep(p, site),
            sites => Ok(self.advance(&p.state, Turn::place(self, p, sites), p.ply + 1)),
        }
    }
    fn transition(&self, after: &Position<State>, _: &Move) -> Option<String> {
        after.state.failure.map(|reason| match self.failure_rule {
            FailedPlacement::Retry => format!("{reason} — retry"),
            _ => format!("{reason} — involuntary pass"),
        })
    }

    fn outcomes(&self, p: &Position<State>) -> Vec<Chance> {
        if !self.automatic(p) {
            return vec![];
        }
        let group = p.state.active().unwrap();
        group
            .sites
            .iter()
            .map(|id| id.index())
            .map(|site| Chance {
                id: format!("keep:{site}"),
                label: self.keep_label(group, site),
                weight: 1,
            })
            .collect()
    }
    fn resolve(&self, p: &Position<State>, id: &str) -> Result<Position<State>> {
        if !self.automatic(p) {
            return Err("No random choice is pending.".into());
        }
        let site = id
            .strip_prefix("keep:")
            .and_then(|s| s.parse().ok())
            .ok_or("Unknown stone.")?;
        self.keep(p, site)
    }
    fn forced(&self, p: &Position<State>) -> Option<Move> {
        (p.result.is_none()
            && p.state.pending.is_none()
            && p.state.world.resigned.contains(&p.actor))
        .then(Move::default)
    }
    fn resign(&self, p: &Position<State>, actor: usize) -> Result<Position<State>> {
        if p.result.is_some() {
            return Err("That seat cannot resign.".into());
        }
        let mut next = p.clone();
        next.state.world.resign(actor)?;
        next.result = self.go.outcome(&next.state.world, p.ply);
        if next.result.is_some() {
            next.state.pending = None;
        }
        Ok(next)
    }
    fn retained(&self, previous: &Position<State>, target: &Position<State>) -> Vec<crate::Id> {
        previous
            .state
            .world
            .retained_resignations(&target.state.world)
    }
}
