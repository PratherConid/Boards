use super::{
    branch,
    recipes::Setup,
    record::{Decision, Event, Record, Teacher},
    streams::Streams,
    Options, Player,
};
use crate::{
    ai::{
        report::Candidate,
        scorer::Scorer,
        search::DecisionOptions,
        task::{Port, Task},
        Budget, Evaluate, MoveSampler, Search,
    },
    game::Sampler,
    moves::Choice,
    sampling::ChanceTable,
    GameOperation, Id, Result,
};
use std::{sync::Arc, time::Instant};

fn choose(candidates: &[Candidate], sample: bool, rng: &mut Sampler) -> Choice {
    if sample {
        let total = candidates.iter().map(|c| u64::from(c.visits)).sum();
        let mut r = rng.index_u64(total);
        for c in candidates {
            if r < u64::from(c.visits) {
                return c.choice.clone();
            }
            r -= u64::from(c.visits);
        }
    }
    candidates[0].choice.clone()
}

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
        Ok(Task::new(|port| self.start(game, port)))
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
        let encoder = registry.training_encoder(o.encoder.as_deref())?;
        // Binding the teacher below validates its grid. A built-in teacher
        // or one using a different grid still needs the learner's fit check.
        let teacher_grid = players[0]
            .model
            .as_ref()
            .and_then(|m| m.contract.grid.as_ref());
        if let Some(grid) = o.grid.as_ref().filter(|g| Some(*g) != teacher_grid) {
            encoder.ok_or("A grid needs a neural encoder.")?;
            grid.check(&game.info().board)?;
        }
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
            let start = entry.prepare(&game, player.model.as_ref().map(|m| &m.contract))?;
            strategies.push(Strategy::Mcts {
                evaluator: start(&game, port.clone(), k),
                tree: Box::default(),
            });
            teachers.push(identity);
        }
        let mut record = Record::new(
            o,
            index,
            &setup,
            &game,
            teachers,
            encoder.map(|c| c.contract.encoder.clone()),
        )?;
        let streams = Streams::new(o, index);
        let mut open_rng = streams.shared("opening");
        let mut chance_rng = streams.shared("chance");
        let finish = game.info().finish();
        let mut line = vec![game.initial()?];
        for event in &setup.branch {
            let (next, saved) = branch::restore(&game, line.last().unwrap(), event)?;
            line.push(next);
            record.events.push(saved);
        }
        while line.last().unwrap().result.is_none() {
            let node = record.events.len();
            if node >= o.max_events {
                return Err("Reached --max-events without a result.".into());
            }
            let position = line.last().unwrap();
            let id = Id::from(node);
            let next_id = Id::from(node + 1);
            let outcomes = game.outcomes(position);
            if !outcomes.is_empty() {
                let table = ChanceTable::new(outcomes)?;
                let outcome = table.ids()[table.draw(&mut chance_rng)].clone();
                line.push(game.resolve(position, &outcome)?);
                for tree in strategies.iter_mut().filter_map(Strategy::tree) {
                    tree.resolved(id, next_id, &outcome);
                }
                record.events.push(Event::Chance { outcome });
                continue;
            }

            let actor = game
                .actor(position)
                .ok_or("No decision in an active game.")?;
            let k = record.seat_players[actor.index()];
            let (choice, decision) = if let Some(m) = game.forced(position) {
                (game.validate(position, &m)?, Decision::Forced)
            } else if position.ply < o.opening {
                (
                    game.random_move(position, &[], &mut open_rng)?,
                    Decision::Opening,
                )
            } else {
                match (&mut strategies[k], game.recovery_move(position)) {
                    (_, Some(recovery)) => (recovery, Decision::Recovery),
                    (Strategy::Sample(sampler), None) => (
                        (sampler.pick)(&game, position, &[], &mut streams.game("sample", node))?,
                        Decision::Sample,
                    ),
                    (
                        Strategy::Mcts {
                            evaluator: eval,
                            tree,
                        },
                        None,
                    ) => {
                        let start = Instant::now();
                        let full = !training
                            || streams.game("budget", node).fraction() >= o.cheap_probability;
                        let visits = if full { o.visits } else { o.cheap_visits };
                        let budget =
                            Budget::new(if o.ms.is_some() { u32::MAX } else { visits }, o.ms);
                        let sample =
                            training && eval.policy.sample(position.ply, game.info().board.len());
                        let options = DecisionOptions {
                            budget,
                            search: streams.game("search", node),
                            noise: training.then(|| streams.game("exploration", node)),
                            force_visits: training && full,
                            record_prefixes: training && full,
                            record_paths: sample,
                        };
                        let stats = tree.decision(&game, id, &line, eval, options).await?;
                        record.searches[k] += 1;
                        record.visits[k] += u64::from(stats.added);
                        record.latency_us[k].push(start.elapsed().as_micros() as u64);
                        let chosen = choose(
                            &stats.candidates,
                            sample,
                            &mut streams.game("sampling", node),
                        );
                        if training && full {
                            let trace = tree.trace(&game, position, &chosen, &stats, eval).await?;
                            record.examples.extend(super::targets::examples(
                                id,
                                position.ply,
                                actor,
                                trace,
                            ));
                        }
                        (
                            chosen,
                            Decision::Search {
                                full,
                                inherited: stats.inherited,
                                inherited_complete: stats.inherited_complete,
                                added: stats.added,
                                sampled: stats.paths,
                            },
                        )
                    }
                }
            };
            // Some games sort sites in the structured move. Preserve the exact
            // path selected in the search tree for conditional training targets.
            let checked = game.validate(position, &choice.r#move)?;
            let next = game.play(position, &checked)?;
            for tree in strategies.iter_mut().filter_map(Strategy::tree) {
                tree.played(id, next_id, &checked, finish);
            }
            record
                .events
                .push(Event::played(position, choice, finish, decision));
            line.push(next);
        }
        record.complete(&game, line.last().unwrap())?;
        Ok(record)
    }
}
