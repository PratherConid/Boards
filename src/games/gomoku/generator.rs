use super::Variant;
use crate::{
    ai::generation::{Generator, Literal},
    generated::{fields, Board, Fields},
    Result,
};

impl Literal for Variant {}

fields! {
    pub(crate) struct Rules => Values {
        size: Generator<u64> => "size",
        variant: Generator<Variant> => "variant",
        win_length: Generator<u64> => "winLength",
    }
}

impl Fields for Rules {
    type Game = super::Gomoku;

    fn build(fields: Values, _: Option<crate::graph::Graph>) -> Result<Self::Game> {
        Self::Game::from_options(
            fields.size.map(|n| n as usize),
            fields.variant,
            fields.win_length,
        )
    }

    fn validate(&self, board: Option<&Board>) -> Result<()> {
        crate::generated::grid_only(board)?;
        if let Some(size) = &self.size {
            let swap = self
                .variant
                .as_ref()
                .is_some_and(|g| g.alternatives().contains(&Variant::Swap2));
            crate::generated::square(size, if swap { 2 } else { 1 })?;
        }
        if self
            .win_length
            .as_ref()
            .is_some_and(|w| !w.within(super::valid_target))
        {
            return Err("Stones in a row to win must be a positive integer.".into());
        }
        Ok(())
    }
}
