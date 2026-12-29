//! Optional source audit. Normal replay never depends on a generator, a
//! font file, a model, or a random draw remaining available.
use super::{
    branch,
    record::Record,
    schedule::Pool,
    sources::{Opening, Setup},
    streams::Streams,
};
use crate::{ai::Evaluate, GameOperation, Result};
use serde_json::json;

pub fn check(pool: &Pool, record: &Record) -> Result<()> {
    let streams = Streams::seeded(
        record.seed.value(),
        &record.split,
        record.index,
        &record.plan,
    );
    let Opening { config, setup } = pool.draw(&streams, record.origin.head)?;
    if setup.origin != record.origin || setup.branch.len() != record.branch_length {
        return Err("Source, generator or starting branch changed.".into());
    }
    config.apply(Check { setup, record })
}

struct Check<'a> {
    setup: Setup,
    record: &'a Record,
}

impl GameOperation for Check<'_> {
    type Output = ();

    fn apply<G: Evaluate>(self, game: G) -> Result<()> {
        let setup = self.setup;
        if json!(game.definition()) != self.record.config
            || setup
                .rules
                .is_some_and(|revision| revision != game.info().version)
        {
            return Err("The source produced a different setup.".into());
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
