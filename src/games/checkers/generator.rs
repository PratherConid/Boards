use super::Variant;
use crate::{
    ai::generation::{GeneratedVec, Generator, Literal},
    generated::{fields, Board, Dimensions, Fields},
    Result,
};

impl Literal for Variant {}

fields! {
    pub(crate) struct Rules => Values {
        variant: Generator<Variant> => "variant",
        dimensions: Generator<Dimensions> => "dimensions",
        side: Generator<i8> => "side",
        setup: GeneratedVec<Generator<i8>> => "setup",
    }
}

impl Fields for Rules {
    type Game = super::Checkers;

    fn build(fields: Values, _: Option<crate::graph::Graph>) -> Result<Self::Game> {
        Self::Game::from_options(fields.variant, fields.dimensions, fields.side, fields.setup)
    }

    fn validate(&self, board: Option<&Board>) -> Result<()> {
        crate::generated::grid_only(board)?;
        if let Some(dims) = &self.dimensions {
            for d in dims.alternatives() {
                d.check(2, 3)?;
            }
        }
        if self
            .side
            .as_ref()
            .is_some_and(|g| g.values().any(|n| !matches!(n, -1 | 1)))
        {
            return Err("Choose a checkers side of 1 or -1.".into());
        }
        if let Some(setup) = &self.setup {
            for cells in setup.alternatives() {
                if cells.iter().any(|g| !g.within(|v| (-2..=2).contains(&v))) {
                    return Err("Invalid checkers piece code.".into());
                }
            }
        }
        Ok(())
    }
}
