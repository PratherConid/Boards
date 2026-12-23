use crate::{
    ai::generation::Generator,
    chess::{
        generator::{board_request, layout, shuffle},
        geometry::LayoutKind,
        program::BASE_DEFINITIONS,
    },
    generated::{fields, Board, Dimensions, Fields, Origin},
    graph::Graph,
    Result,
};

fields! {
    pub(crate) struct Rules => Values {
        variant: Generator<LayoutKind> => "variant",
        dimensions: Generator<Dimensions> => "dimensions",
        size: Generator<u64> => "size",
        position: Generator<String> => "position",
        seed: Generator<u64> => "seed",
        randomized: Generator<bool> => "randomized",
        programs: Generator<Programs> => "programs",
    }
}

fields! {
    struct Programs => DrawnPrograms {
        base: Generator<String> => "base_definitions",
        queen: Generator<String> => "queen",
    }
}

impl Fields for Rules {
    type Game = super::Amazons;

    fn on_cleg(fields: &mut Values, _: &Graph, origin: &mut Origin, seed: u32) -> Result<()> {
        if fields.randomized == Some(true) {
            fields.seed = Some(u64::from(seed));
            origin.opening_seed = Some(seed);
        }
        Ok(())
    }

    fn build(fields: Values, board: Option<Graph>) -> Result<Self::Game> {
        let layout = board_request(board, fields.variant, fields.dimensions, fields.size)?;
        let mut programs = std::collections::BTreeMap::new();
        if let Some(changes) = fields.programs {
            if let Some(base) = changes.base {
                programs.insert(BASE_DEFINITIONS.into(), base);
            }
            if let Some(queen) = changes.queen {
                programs.insert("queen".into(), queen);
            }
        }
        Self::Game::from_options(
            layout,
            fields.position,
            fields.seed.map(|s| s as u32),
            programs,
        )
    }

    fn validate(&self, board: Option<&Board>) -> Result<()> {
        layout(
            board,
            self.variant.as_ref(),
            self.dimensions.as_ref(),
            self.size.as_ref(),
            LayoutKind::Rectangular,
        )?;
        shuffle(
            board,
            self.seed.as_ref(),
            self.randomized.as_ref(),
            self.position.is_some(),
        )
    }
}
