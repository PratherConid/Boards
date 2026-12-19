use super::{
    branch,
    recipes::Setup,
    record::{Decision, Event, Record, Teacher},
    streams::Streams,
    Options, Player,
};
use crate::{
    ai::{
        scorer::Scorer,
        task::{Port, Task},
        Evaluate, MoveSampler, Search,
    },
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
        let training = o.against.is_none();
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
            let binding = entry.prepare(&game, player.model.as_ref().map(|m| &m.contract))?;
            strategies.push(Strategy::Mcts {
                evaluator: binding.scorer(&game, port.clone(), k),
                tree: Box::default(),
            });
            teachers.push(identity);
        }
        let (encoder, options) = if training {
            let teacher = players[0].model.as_ref().map(|m| &m.contract);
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
        while position.result.is_none() {
            let node = record.events.len();
            if node >= o.max_events {
                return Err("Reached --max-events without a result.".into());
            }
            let id = Id::from(node);
            let next_id = Id::from(node + 1);
            let outcomes = game.outcomes(&position);
            if !outcomes.is_empty() {
                let table = ChanceTable::new(outcomes)?;
                let outcome = table.ids()[table.draw(&mut chance_rng)].clone();
                position = game.resolve(&position, &outcome)?;
                for tree in strategies.iter_mut().filter_map(Strategy::tree) {
                    tree.resolved(id, next_id, &outcome);
                }
                record.events.push(Event::Chance { outcome });
                continue;
            }

            let actor = game
                .actor(&position)
                .ok_or("No decision in an active game.")?;
            let k = record.seat_players[actor.index()];
            let (choice, decision) = if let Some(m) = game.forced(&position) {
                (game.validate(&position, &m)?, Decision::Forced)
            } else if position.ply < o.opening {
                (
                    game.random_move(&position, &[], &mut open_rng)?,
                    Decision::Opening,
                )
            } else {
                match (&mut strategies[k], game.recovery_move(&position)) {
                    (_, Some(recovery)) => (recovery, Decision::Recovery),
                    (Strategy::Sample(sampler), None) => (
                        (sampler.pick)(&game, &position, &[], &mut streams.game("sample", node))?,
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
            };
            // Some games sort sites in the structured move. Preserve the exact
            // path selected in the search tree for conditional training targets.
            let checked = game.validate(&position, &choice.r#move)?;
            let next = game.play(&position, &checked)?;
            for tree in strategies.iter_mut().filter_map(Strategy::tree) {
                tree.played(id, next_id, &checked, finish);
            }
            record
                .events
                .push(Event::played(&position, choice, finish, decision));
            position = next;
        }
        record.complete(&game, &position)?;
        Ok(record)
    }
}
