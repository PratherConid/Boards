//! Go's model key is the same comparison as Goes' weak_equal. The input
//! descriptor belongs to the model. It never changes which programs match.
mod descriptor;
#[cfg(test)]
mod tests;
mod vertex;

use super::{
    config::{Config, REVISION},
    Go, State,
};
use crate::{
    ai::{Codec, Encoder, Encoding, Layout, ModelConfig, ValueHead},
    Result,
};
use descriptor::{Context, Descriptor};
use serde_json::{json, Value};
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
        let board = match &self.config.program {
            Some(program) => json!({"cleg":program}),
            None => json!({"neighbors":self.info.board.neighbors}),
        };
        self.config.encoder(board)
    }

    #[cfg(all(feature = "training", not(target_arch = "wasm32")))]
    pub(crate) fn describe_program(
        rules: Value,
        program: crate::cleg::Origin,
        request: crate::ai::ModelRequest<'_>,
    ) -> Result<crate::ai::Contract> {
        let rules = Rc::new(Config::rules(rules, None)?);
        let encoder = rules.encoder(json!({"cleg":program.identity()?}));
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
    pub(super) fn encoder(self: &Rc<Self>, board: Value) -> Encoder<Go> {
        let config = ModelConfig {
            board,
            rules: self.model_rules(),
        };
        let rules = Rc::clone(self);
        Encoder::new("go", REVISION, "go-graph-v3", config, move |input| {
            rules.codec(input)
        })
    }

    fn model_rules(&self) -> Value {
        let limited = |row: &[Option<u64>]| row.iter().map(Option::is_some).collect::<Vec<_>>();
        let mut rules = self.common_rule_fields();
        rules["playerLimits"] = json!(self
            .player_limits
            .iter()
            .map(|row| limited(row))
            .collect::<Vec<_>>());
        rules["globalLimits"] = json!(limited(&self.global_limits));
        rules
    }

    fn codec(&self, mut encoding: Encoding<'_>) -> Result<Codec<Go>> {
        let c = self;
        let input = Descriptor::resolve(c, &mut encoding)?;
        let (sites, vertex) = VertexLayout::new(c, &input, encoding.expected_layout)?;
        let (context, global) = Context::new(c, &input)?;
        let mut extras = Vec::new();
        color_fields(&mut extras, "stone", c.stones.len());
        extras.push("finish".into());
        let mut ownership = vec!["neutral".into()];
        color_fields(&mut ownership, "stone", c.stones.len());
        color_fields(&mut ownership, "territory", c.stones.len());
        let layout = Layout {
            vertex,
            global,
            extras,
            ownership,
            values: (0..c.seat_count).map(|s| format!("seat.{s}")).collect(),
        };
        Ok(Codec::new(
            encoding.contract(layout),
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
