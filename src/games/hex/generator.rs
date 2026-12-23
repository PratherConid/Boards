use crate::{
    ai::generation::Generator,
    generated::{fields, Board, Fields},
    Result,
};

fields! {
    pub(crate) struct Rules => Values {
        size: Generator<u64> => "size",
        swap: Generator<bool> => "swap",
    }
}

impl Fields for Rules {
    type Game = super::Hex;

    fn build(fields: Values, _: Option<crate::graph::Graph>) -> Result<Self::Game> {
        Self::Game::from_options(fields.size.map(|n| n as usize), fields.swap)
    }

    fn validate(&self, board: Option<&Board>) -> Result<()> {
        crate::generated::grid_only(board)?;
        if let Some(size) = &self.size {
            crate::generated::square(size, 1)?;
        }
        Ok(())
    }
}
