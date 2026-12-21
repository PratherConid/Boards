//! The model chooses its applicability predicate and input descriptor independently.
mod descriptor;
#[cfg(test)]
mod tests;
mod vertex;

use super::{
    config::{Config, REVISION},
    Go, State,
};
use crate::{
    ai::{Codec, Encoder, Encoding, GameConfigMatcher, InputLayout, OutputLayout, ValueHead},
    Result,
};
use descriptor::{Context, Descriptor};
#[cfg(any(test, all(feature = "training", not(target_arch = "wasm32"))))]
use serde_json::Value;
use std::rc::Rc;
use vertex::VertexLayout;

fn color_fields(fields: &mut Vec<String>, name: &str, count: usize) {
    fields.extend((1..=count).map(|k| format!("{name}.{k}")));
}

fn bits(n: u64) -> usize {
    (u64::BITS - n.leading_zeros()) as usize
}

/// Channel k encodes max(0, 1 - value / 2^k), including for zero.
fn clamp_scale(value: u64, width: usize) -> impl Iterator<Item = f32> {
    let mut scaled = value as f32;
    (0..width).map(move |_| {
        let x = (1. - scaled).max(0.);
        scaled *= 0.5;
        x
    })
}

impl Go {
    pub(super) fn encoder(&self) -> Encoder<Self> {
        let graph = self
            .config
            .program
            .is_none()
            .then(|| self.info.board.neighbors.clone());
        self.config.encoder(graph)
    }

    #[cfg(all(feature = "training", not(target_arch = "wasm32")))]
    pub(crate) fn describe_program(
        rules: Value,
        program: crate::cleg::Origin,
        request: crate::ai::ModelRequest<'_>,
    ) -> Result<crate::ai::Contract> {
        let mut rules = Config::rules(rules, None)?;
        rules.program = Some(crate::cleg::program_identity(&program.source)?);
        let encoder = Rc::new(rules).encoder(None);
        // A fixed graph can supply the primary model's default bound. No
        // sampling or execution of additional programs is needed.
        let vertices = if program.seed.is_some()
            && request.grid.is_none()
            && !request.options.contains_key("nBound")
        {
            Some(crate::generated::generate(&program)?.0.len())
        } else {
            None
        };
        encoder.describe(request, vertices)
    }
}

impl Config {
    fn encoder(self: &Rc<Self>, graph: Option<Vec<Vec<crate::Id>>>) -> Encoder<Go> {
        let setup = Rc::clone(self);
        let rules = Rc::clone(self);
        Encoder::new(
            "go",
            REVISION,
            "go-graph-v4",
            move |m| matches!(m, GameConfigMatcher::Go(filter) if filter.matches(&setup, graph.as_ref())),
            move |input| rules.codec(input),
        )
    }

    fn codec(&self, mut encoding: Encoding<'_>) -> Result<Codec<Go>> {
        let c = self;
        let input = Descriptor::resolve(c, &mut encoding)?;
        let (sites, vertex) = VertexLayout::new(c, &input, encoding.expected_inputs)?;
        let (context, global) = Context::new(c, &input)?;
        let inputs = InputLayout { vertex, global };
        let mut extras = Vec::new();
        color_fields(&mut extras, "stone", c.stones.len());
        extras.push("finish".into());
        let mut ownership = vec!["neutral".into()];
        color_fields(&mut ownership, "stone", c.stones.len());
        color_fields(&mut ownership, "territory", c.stones.len());
        let outputs = OutputLayout {
            extras,
            ownership,
            values: (0..c.seat_count).map(|s| format!("seat.{s}")).collect(),
        };
        Ok(Codec::new(
            encoding.contract(inputs, outputs),
            move |game: &Go, p, draft| {
                let turns = &game.config.turns;
                let turn = &turns[p.ply % turns.len()];
                Ok(crate::ai::Features {
                    nodes: sites.encode(&p.state, turn, draft)?,
                    context: context.encode(&p.state.world, p.ply),
                })
            },
            ValueHead::Seats,
        ))
    }
}
