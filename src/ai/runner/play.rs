//! A live game owns its rule state, record and random streams. At a ply
//! boundary it can give up its current model and resume on the same thread.
use super::{
    branch,
    driver::Round,
    record::{Decision, Event, MoveTrace, Record, Teacher},
    sources::{Opening, Setup},
    streams::Streams,
};
use crate::{
    ai::{
        scorer::Scorer,
        task::{Port, Task},
        Evaluate, MoveSampler, Registry, Search, Utility,
    },
    event::RuleEvent,
    game::{Position, Sampler, Status},
    sampling::ChanceTable,
    GameOperation, Id, Result,
};

enum Strategy<G: Evaluate> {
    Mcts {
        evaluator: Scorer<G>,
        tree: Box<Search>,
    },
    Sample(&'static MoveSampler<G>),
}

impl<G: Evaluate> Strategy<G> {
    fn tree(&mut self) -> Option<&mut Search> {
        match self {
            Self::Mcts { tree, .. } => Some(tree),
            Self::Sample(_) => None,
        }
    }
}

/// The worker retains only unfinished games between collections.
pub(super) struct Live {
    pub record: Record,
    state: Box<dyn Play>,
}

pub(super) enum End {
    Finished(Record),
    Paused(Live),
}

trait Play {
    fn resume(self: Box<Self>, record: Record, round: &Round) -> Task<'_, End>;
}

impl Live {
    pub fn resume(self, round: &Round) -> Task<'_, End> {
        self.state.resume(self.record, round)
    }
}

struct Start<'a> {
    round: &'a Round,
    index: usize,
    setup: &'a Setup,
}

pub(super) fn start(round: &Round, index: usize, opening: std::sync::Arc<Opening>) -> Result<Live> {
    let Opening { config, setup } = std::sync::Arc::unwrap_or_clone(opening);
    config
        .apply(Start {
            round,
            index,
            setup: &setup,
        })
        .map_err(|e| setup.origin.failure(round.options.seed, e))
}

struct State<G: Evaluate> {
    game: G,
    registry: Registry<G>,
    position: Position<G::State>,
    utility: G::Utility,
    streams: Streams,
    open_rng: Sampler,
    chance_rng: Sampler,
}

impl GameOperation for Start<'_> {
    type Output = Live;
    fn apply<G: Evaluate>(self, game: G) -> Result<Live> {
        let Self {
            round,
            index,
            setup,
        } = self;
        let o = &round.options;
        let utility = G::Utility::read(&o.utility)?;
        let registry = super::lineup::registry(&game)?;
        let (encoder, options) = if o.plan.paired() {
            Default::default()
        } else {
            let teacher = round.players[0].spec().map(|m| &m.contract);
            o.encoder
                .for_selfplay(&game, &registry, teacher, o.grid.as_ref())?
        };
        let mut record = Record::new(
            o,
            index,
            setup,
            &game,
            round.players.len(),
            encoder,
            options,
        )?;
        let mut position = game.initial()?;
        for event in &setup.branch {
            let (next, saved) = branch::restore(&game, &position, event)?;
            position = next;
            record.events.push(saved);
        }
        record.plies = position.ply;
        let streams = Streams::new(o, index);
        let state = Box::new(State {
            game,
            registry,
            position,
            utility,
            open_rng: streams.shared("opening"),
            chance_rng: streams.shared("chance"),
            streams,
        });
        Ok(Live { record, state })
    }
}

impl<G: Evaluate> Play for State<G> {
    fn resume(mut self: Box<Self>, mut record: Record, round: &Round) -> Task<'_, End> {
        Task::new(|port| async move {
            let finished = self
                .play(&mut record, round, port)
                .await
                .map_err(|e| record.origin.failure(record.seed.value(), e))?;
            if finished {
                record
                    .complete(&self.game, &self.position, &self.utility)
                    .map_err(|e| record.origin.failure(record.seed.value(), e))?;
                Ok(End::Finished(record))
            } else {
                record.plies = self.position.ply;
                Ok(End::Paused(Live {
                    record,
                    state: self,
                }))
            }
        })
    }
}

impl<G: Evaluate> State<G> {
    async fn play(&mut self, record: &mut Record, round: &Round, port: Port) -> Result<bool> {
        let players = &round.players;
        let game = &self.game;
        let position = &mut self.position;
        let streams = &self.streams;
        let training = !record.plan.paired();
        let mut strategies = Vec::with_capacity(players.len());
        let mut teachers = Vec::with_capacity(players.len());
        for (k, player) in players.iter().enumerate() {
            if let Some(sampler) = player.selection.sampler(game, training)? {
                strategies.push(Strategy::Sample(sampler));
                teachers.push(Teacher::Sample {
                    algorithm: sampler.id.into(),
                });
                continue;
            }
            let (entry, mut identity) = player.selection.resolve_mcts(&self.registry)?;
            let binding = entry.prepare(game, player.spec())?;
            let evaluator = binding.scorer(game, port.clone(), k, self.utility.clone());
            if evaluator.utility != self.utility {
                if training {
                    return Err(
                        "The self-play model and the game use different utility settings.".into(),
                    );
                }
                if let Teacher::Mcts { model_utility, .. } = &mut identity {
                    *model_utility = Some(evaluator.utility.settings());
                }
            }
            strategies.push(Strategy::Mcts {
                evaluator,
                tree: Box::default(),
            });
            teachers.push(identity);
        }
        // As in Goes, a saved game names the model that finished it.
        record.teachers = teachers;
        let finish = game.info().finish();
        loop {
            let node = record.events.len();
            let id = Id::from(node);
            let next_id = Id::from(node + 1);
            let (choice, decision) = match game.status(position) {
                Status::Terminal { .. } => return Ok(true),
                Status::Decision { .. } if round.stopping() => return Ok(false),
                _ if node >= round.options.max_events => {
                    return Err("Reached --max-events without a result.".into())
                }
                Status::Chance { outcomes } => {
                    let table = ChanceTable::new(outcomes)?;
                    let outcome = table.ids()[table.draw(&mut self.chance_rng)].clone();
                    *position = game.resolve(position, &outcome)?;
                    for tree in strategies.iter_mut().filter_map(Strategy::tree) {
                        tree.resolved(id, next_id, &outcome);
                    }
                    record.events.push(Event {
                        rule: RuleEvent::Chance { outcome },
                        trace: None,
                    });
                    continue;
                }
                Status::Forced { choice, .. } => (choice, Decision::Forced),
                Status::Decision { .. } if position.ply < record.plan.opening() => (
                    game.random_move(position, &[], &mut self.open_rng)?,
                    Decision::Opening,
                ),
                Status::Decision { actor } => {
                    let k = record.seat_players[actor.index()];
                    match (&mut strategies[k], game.recovery_move(position)) {
                        (_, Some(recovery)) => (recovery, Decision::Recovery),
                        (Strategy::Sample(sampler), None) => (
                            (sampler.pick)(game, position, &[], &mut streams.game("sample", node))?,
                            Decision::Sample,
                        ),
                        (Strategy::Mcts { evaluator, tree }, None) => {
                            super::decision::search(
                                game, position, tree, evaluator, streams, record,
                            )
                            .await?
                        }
                    }
                }
            };
            // Search keeps the selected action order for training. Reconstruct
            // the canonical choice when playing it (e.g. an undirected edge).
            let canonical;
            let played = if matches!(decision, Decision::Search { .. }) {
                canonical = game.validate(position, &choice.r#move)?;
                &canonical
            } else {
                &choice
            };
            let next = game.play(position, played)?;
            for tree in strategies.iter_mut().filter_map(Strategy::tree) {
                tree.played(id, next_id, played, finish);
            }
            record.events.push(Event {
                rule: RuleEvent::Move {
                    actor: position.actor,
                    r#move: choice.r#move,
                    automatic: matches!(decision, Decision::Forced),
                },
                trace: Some(MoveTrace::new(
                    position.ply,
                    choice.selections,
                    finish,
                    decision,
                )),
            });
            *position = next;
        }
    }
}
