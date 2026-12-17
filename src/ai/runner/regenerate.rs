//! Optional recipe audit. Normal replay never depends on a generator, a
//! font file, a model, or a random draw remaining available.
use super::{branch, recipes::Setup, record::Record, schedule::Pool, streams::Streams};
use crate::{ai::Evaluate, with_game, GameOperation, Result};
use serde_json::json;

pub fn check(pool: &Pool, record: &Record) -> Result<()> {
    let streams = Streams::seeded(
        record.seed.value(),
        &record.split,
        record.index,
        record.teachers.len() == 2,
    );
    let head = record.origin["head"].as_u64().map(|i| i as usize);
    let setup = pool.draw(&streams, head)?;
    if setup.origin != record.origin || setup.branch.len() != record.branch_length {
        return Err("Source, generator or starting branch changed.".into());
    }
    with_game(setup.config.clone(), Check { setup, record })
}

struct Check<'a> {
    setup: Setup,
    record: &'a Record,
}

impl GameOperation for Check<'_> {
    type Output = ();

    fn apply<G: Evaluate>(self, game: G) -> Result<()> {
        let setup = self.setup;
        if game.resolved_setup(&setup.config) != self.record.config
            || setup
                .rules
                .is_some_and(|revision| revision != game.info().version)
        {
            return Err("The recipe produced a different setup.".into());
        }
        let mut p = game.initial()?;
        for (index, saved) in setup.branch.iter().enumerate() {
            let (next, expected) = branch::restore(&game, &p, saved)?;
            if Some(json!(expected)) != self.record.events.get(index).map(|e| json!(e)) {
                return Err(format!("The starting path changed at event {index}."));
            }
            p = next;
        }
        Ok(())
    }
}
