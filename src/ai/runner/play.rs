use super::{
    branch,
    recipes::Setup,
    record::{Decision, Event, MoveTrace, Record, Teacher},
    streams::Streams,
    Options, Player,
};
use crate::{
    ai::{
        scorer::Scorer,
        task::{Port, Task},
        Evaluate, MoveSampler, Search, Utility,
    },
    event::RuleEvent,
    game::Status,
    sampling::ChanceTable,
    GameOperation, Id, Result,
};
use std::sync::Arc;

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

struct Run<'a> {
    o: &'a Options,
    index: usize,
    setup: Arc<Setup>,
    players: &'a [Player],
}

pub fn play<'a>(
    o: &'a Options,
    index: usize,
    setup: Arc<Setup>,
    players: &'a [Player],
) -> Result<Task<'a, Record>> {
    crate::with_game(
        setup.config.clone(),
        Run {
            o,
            index,
            setup,
            players,
        },
    )
}

impl<'a> GameOperation for Run<'a> {
    type Output = Task<'a, Record>;
    fn apply<G: Evaluate>(self, game: G) -> Result<Self::Output> {
        let source = self.setup.origin.source;
        let seed = self.o.seed;
        let board_seed = self
            .setup
            .origin
            .generator
            .as_ref()
            .and_then(|g| g["program"]["seed"].as_u64());
        Ok(Task::new(|port| async move {
            self.start(game, port).await.map_err(|e| match board_seed {
                Some(board) => format!("Source {source}, run seed {seed}, Cleg seed {board}: {e}"),
                None => format!("Source {source}, run seed {seed}: {e}"),
            })
        }))
    }
}

impl Run<'_> {
    async fn start<G: Evaluate>(self, game: G, port: Port) -> Result<Record> {
        let Self {
            o,
            index,
            setup,
            players,
        } = self;
        let training = !o.plan.paired();
        let utility = G::Utility::read(&o.utility)?;
        let registry = super::lineup::registry(&game)?;
        let mut strategies = Vec::with_capacity(players.len());
        let mut teachers = Vec::with_capacity(players.len());
        for (k, player) in players.iter().enumerate() {
            if let Some(sampler) = player.selection.sampler(&game, training)? {
                strategies.push(Strategy::Sample(sampler));
                teachers.push(Teacher::Sample {
                    algorithm: sampler.id.into(),
                });
                continue;
            }
            let (entry, identity) = player.selection.resolve_mcts(&registry)?;
            let binding = entry.prepare(&game, player.model.as_ref().map(|m| &m.spec))?;
            strategies.push(Strategy::Mcts {
                evaluator: binding.scorer(&game, port.clone(), k, utility.clone()),
                tree: Box::default(),
            });
            teachers.push(identity);
        }
        let (encoder, options) = if training {
            let teacher = players[0].model.as_ref().map(|m| &m.spec.contract);
            o.encoder
                .for_selfplay(&game, &registry, teacher, o.grid.as_ref())?
        } else {
            // A paired match has two independent player contracts and no learner.
            Default::default()
        };
        let mut record = Record::new(o, index, &setup, &game, teachers, encoder, options)?;
        let streams = Streams::new(o, index);
        let mut open_rng = streams.shared("opening");
        let mut chance_rng = streams.shared("chance");
        let finish = game.info().finish();
        let mut position = game.initial()?;
        for event in &setup.branch {
            let (next, saved) = branch::restore(&game, &position, event)?;
            position = next;
            record.events.push(saved);
        }
        loop {
            let node = record.events.len();
            let id = Id::from(node);
            let next_id = Id::from(node + 1);
            let (choice, decision) = match game.status(&position) {
                Status::Terminal { .. } => break,
                _ if node >= o.max_events => {
                    return Err("Reached --max-events without a result.".into())
                }
                Status::Chance { outcomes } => {
                    let table = ChanceTable::new(outcomes)?;
                    let outcome = table.ids()[table.draw(&mut chance_rng)].clone();
                    position = game.resolve(&position, &outcome)?;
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
                Status::Decision { .. } if position.ply < o.plan.opening() => (
                    game.random_move(&position, &[], &mut open_rng)?,
                    Decision::Opening,
                ),
                Status::Decision { actor } => {
                    let k = record.seat_players[actor.index()];
                    match (&mut strategies[k], game.recovery_move(&position)) {
                        (_, Some(recovery)) => (recovery, Decision::Recovery),
                        (Strategy::Sample(sampler), None) => (
                            (sampler.pick)(
                                &game,
                                &position,
                                &[],
                                &mut streams.game("sample", node),
                            )?,
                            Decision::Sample,
                        ),
                        (Strategy::Mcts { evaluator, tree }, None) => {
                            super::decision::search(
                                &game,
                                &position,
                                tree,
                                evaluator,
                                &streams,
                                &mut record,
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
                canonical = game.validate(&position, &choice.r#move)?;
                &canonical
            } else {
                &choice
            };
            let next = game.play(&position, played)?;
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
            position = next;
        }
        record.complete(&game, &position, &utility)?;
        Ok(record)
    }
}
