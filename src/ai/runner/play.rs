use super::{
    branch,
    recipes::Setup,
    record::{Decision, Event, Record},
    streams::Streams,
    Options, Player,
};
use crate::{
    ai::{
        report::Candidate,
        task::{Port, Task},
        Budget, Evaluate, Registry, Search, Strategy,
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

struct Run<'a> {
    o: &'a Options,
    index: usize,
    setup: Arc<Setup>,
    players: &'a [Player; 2],
}

pub fn play<'a>(
    o: &'a Options,
    index: usize,
    setup: Arc<Setup>,
    players: &'a [Player; 2],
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
        let registry = Registry::new(&game)?;
        let encoder = registry.training_encoder(o.encoder.as_deref())?;
        // Binding the teacher below validates its grid. A built-in teacher
        // or one using a different grid still needs the learner's fit check.
        let teacher_grid = players[0]
            .model
            .as_ref()
            .and_then(|m| m.contract.grid.as_ref());
        if let Some(grid) = o.grid.as_ref().filter(|g| Some(*g) != teacher_grid) {
            encoder
                .ok_or("A CNN needs a neural encoder.")?
                .contract
                .check_grid(&game.info().board, grid)?;
        }
        let mut record = Record::new(
            o,
            index,
            &setup,
            &game,
            players,
            encoder.map(|c| c.contract.encoder.clone()),
        )?;
        let bind = |k: usize| {
            let player = &players[k];
            let entry = registry.get(player.id)?;
            let start = entry.prepare(&game, player.model.as_ref().map(|m| &m.contract))?;
            Ok::<_, String>(start(&game, port.clone(), k))
        };
        let mut strategies = [bind(0)?, bind(1)?];
        if !training && game.info().seats.len() != 2 {
            return Err(
                "Paired matches require two seats. Self-play accepts any seat count.".into(),
            );
        }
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
        let mut trees = [Search::default(), Search::default()];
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
                for tree in &mut trees {
                    tree.resolved(id, next_id, &outcome);
                }
                record.events.push(Event::Chance { outcome });
                continue;
            }

            let actor = game
                .actor(position)
                .ok_or("No decision in an active game.")?;
            let k = if training {
                0
            } else {
                (index % 2 + actor.index()) % 2
            };
            let (choice, decision) = if let Some(m) = game.forced(position) {
                (game.validate(position, &m)?, Decision::Forced)
            } else if position.ply < o.opening {
                (
                    game.random_move(position, &mut open_rng)?,
                    Decision::Opening,
                )
            } else {
                match (&mut strategies[k], game.recovery_move(position)) {
                    (Strategy::Direct(pick), _) => (
                        pick(&game, position, &[], &mut streams.game("direct", node))?,
                        Decision::Direct,
                    ),
                    (_, Some(recovery)) => (recovery, Decision::Recovery),
                    (Strategy::Search(eval), None) => {
                        let start = Instant::now();
                        let full = !training
                            || streams.game("budget", node).fraction() >= o.cheap_probability;
                        let visits = if full { o.visits } else { o.cheap_visits };
                        let budget =
                            Budget::new(if o.ms.is_some() { u32::MAX } else { visits }, o.ms);
                        let tree = &mut trees[k];
                        tree.start(&game, id, position, &[], eval).await?;
                        if training {
                            tree.explore(&mut streams.game("exploration", node), full);
                        }
                        let inherited = tree.visits();
                        // A previous traversal may have ended at any prefix.
                        // Only visits reaching Finish contribute to sampling.
                        let mut inherited_complete = 0;
                        if inherited != 0 {
                            tree.paths(0, finish, |_, i, _| {
                                inherited_complete += tree.nodes[i].visits
                            });
                        }
                        tree.run(
                            &game,
                            position,
                            budget,
                            &mut streams.game("search", node),
                            eval,
                            &line,
                        )
                        .await?;
                        let added = tree.visits() - inherited;
                        record.searches[k] += 1;
                        record.visits[k] += u64::from(added);
                        let candidates = tree.candidates(finish)?;
                        record.latency_us[k].push(start.elapsed().as_micros() as u64);
                        let sample = training && position.ply < game.info().board.len() / 2;
                        let chosen =
                            choose(&candidates, sample, &mut streams.game("sampling", node));
                        if training && full {
                            record
                                .examples
                                .extend(tree.examples(&game, position, id, &chosen, eval).await?);
                        }
                        let sampled = if sample {
                            candidates
                                .into_iter()
                                .map(|c| (c.choice.selections, c.visits))
                                .collect()
                        } else {
                            vec![]
                        };
                        (
                            chosen,
                            Decision::Search {
                                full,
                                inherited,
                                inherited_complete,
                                added,
                                sampled,
                            },
                        )
                    }
                }
            };
            // Some games sort sites in the structured move. Preserve the exact
            // path selected in the search tree for conditional training targets.
            let checked = game.validate(position, &choice.r#move)?;
            let next = game.play(position, &checked)?;
            for tree in &mut trees {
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
