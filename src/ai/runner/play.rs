use super::{options::Options, targets::Example, Player};
use crate::{
    ai::{evaluation::utilities, report::Candidate, Budget, Evaluate, Registry, Search, Strategy},
    game::{Outcome, Sampler},
    moves::{Choice, Move},
    sampling::ChanceTable,
    GameOperation, Id, Result,
};
use serde::Serialize;
use serde_json::Value;
use std::time::Instant;

#[derive(Serialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
enum Event {
    Move {
        actor: Id,
        r#move: Move,
        automatic: bool,
    },
    Chance {
        outcome: String,
    },
}

#[derive(Serialize)]
pub struct Record {
    pub index: usize,
    config: Value,
    encoder: Option<&'static str>,
    pub plies: usize,
    events: Vec<Event>,
    pub result: Outcome,
    values: Vec<f32>,
    examples: Vec<Example>,
    pub searches: [u64; 2],
    pub visits: [u64; 2],
    #[serde(skip)]
    pub latency_us: [Vec<u64>; 2],
}

impl Record {
    pub fn samples(&self) -> usize {
        self.examples.len()
    }
}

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
    config: &'a Value,
    players: &'a mut [Player; 2],
}

pub fn play(o: &Options, index: usize, players: &mut [Player; 2]) -> Result<Record> {
    let n = if o.against.is_none() {
        index
    } else {
        index / 2
    };
    let config = &o.configurations[n % o.configurations.len()];
    crate::with_game(
        config.clone(),
        Run {
            o,
            index,
            config,
            players,
        },
    )
}

impl GameOperation for Run<'_> {
    type Output = Record;

    fn apply<G: Evaluate + 'static>(self, game: G) -> Result<Record> {
        let Self {
            o,
            index,
            config,
            players,
        } = self;
        let training = o.against.is_none();
        let registry = Registry::new(&game)?;
        let encoder = registry.training_encoder(players[0].id.unwrap_or(registry.default_id()));
        let [first, second] = players.each_mut().map(|player| match player.id {
            Some(id) => registry.get(id)?.bind(&game, &mut player.backend),
            None => Ok(Strategy::Direct(|game: &G, position, _, rng| {
                game.random_move(position, rng)
            })),
        });
        let mut strategies = [first?, second?];
        let seats = game.info().seats.len();
        if !training && seats != 2 {
            return Err(
                "Paired matches require two seats. Self-play accepts any seat count.".into(),
            );
        }
        let seed = |n: usize| {
            o.seed
                .wrapping_add((n as u64).wrapping_mul(0xd1342543de82ef95))
        };
        let pair = if training { index } else { index / 2 };
        let mut open_rng = Sampler(seed(pair) ^ 0xc05baa98);
        let mut chance_rng = Sampler(seed(pair) ^ 0x36c1f52d);
        let mut rng = Sampler(seed(index));
        let finish = game.info().finish();
        let mut line = vec![game.initial()?];
        let mut trees = [Search::default(), Search::default()];
        let mut examples = vec![];
        let mut events = vec![];
        let mut searches = [0, 0];
        let mut latency_us = [vec![], vec![]];
        let mut visits = [0, 0];
        while line.last().unwrap().result.is_none() {
            if events.len() >= o.max_events {
                return Err(format!(
                    "Game {index} reached --max-events without a result."
                ));
            }
            let position = line.last().unwrap();
            let id = Id::from(events.len());
            let next_id = Id::from(events.len() + 1);
            let outcomes = game.outcomes(position);
            if !outcomes.is_empty() {
                let table = ChanceTable::new(outcomes)?;
                let outcome = table.ids()[table.draw(&mut chance_rng)].clone();
                line.push(game.resolve(position, &outcome)?);
                for tree in &mut trees {
                    tree.resolved(id, next_id, &outcome);
                }
                events.push(Event::Chance { outcome });
                continue;
            }
            let actor = game
                .actor(position)
                .ok_or("No decision or outcome in an active game.")?;
            let k = if training {
                0
            } else {
                (index + actor.index()) % 2
            };
            let strategy = &mut strategies[k];
            let forced = game.forced(position);
            let choice = if let Some(ref m) = forced {
                game.validate(position, m)?
            } else if !training && position.ply < o.opening {
                game.random_move(position, &mut open_rng)?
            } else {
                match (strategy, game.recovery_move(position)) {
                    (Strategy::Direct(pick), _) => pick(&game, position, &[], &mut rng)?,
                    (_, Some(recovery)) => game.validate(position, &recovery.r#move)?,
                    (Strategy::Search(eval), None) => {
                        let start = Instant::now();
                        let full = !training || rng.fraction() >= o.cheap_probability;
                        let count = if full { o.visits } else { o.cheap_visits };
                        let budget =
                            Budget::new(if o.ms.is_some() { u32::MAX } else { count }, o.ms);
                        let tree = &mut trees[k];
                        let eval = eval.as_mut();
                        tree.start(&game, id, position, &[], eval)?;
                        if training {
                            tree.explore(&mut rng, full);
                        }
                        let reused = tree.visits();
                        tree.run(&game, position, budget, &mut rng, eval, &line)?;
                        searches[k] += 1;
                        visits[k] += u64::from(tree.visits() - reused);
                        let candidates = tree.candidates(finish)?;
                        latency_us[k].push(start.elapsed().as_micros() as u64);
                        let chosen = choose(
                            &candidates,
                            training && position.ply < game.info().board.len() / 2,
                            &mut rng,
                        );
                        if training && full {
                            examples.extend(tree.examples(
                                &game,
                                position,
                                id,
                                &chosen,
                                eval,
                                encoder.map(|(_, encode)| encode),
                            )?);
                        }
                        game.validate(position, &chosen.r#move)?
                    }
                }
            };
            line.push(game.play(position, &choice)?);
            for tree in &mut trees {
                tree.played(id, next_id, &choice, finish);
            }
            events.push(Event::Move {
                actor,
                r#move: choice.r#move,
                automatic: forced.is_some(),
            });
        }
        let last = line.pop().unwrap();
        let result = last.result.unwrap();
        let values = utilities(&result, seats);
        for e in &mut examples {
            e.value = values[e.actor.index()];
        }
        Ok(Record {
            index,
            config: config.clone(),
            encoder: encoder.map(|(id, _)| id),
            events,
            plies: last.ply,
            result,
            values,
            examples,
            visits,
            searches,
            latency_us,
        })
    }
}
