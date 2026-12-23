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
    ai::{
        Codec, Contract, Encoder, Encoding, GameConfigMatcher, InputLayout, OutputLayout, ValueHead,
    },
    Result,
};
use descriptor::{Context, Descriptor};
use std::rc::Rc;
use vertex::VertexLayout;

fn color_fields(fields: &mut Vec<String>, name: &str, count: usize) {
    fields.extend((1..=count).map(|k| format!("{name}.{k}")));
}

fn bits(n: u64) -> usize {
    (u64::BITS - n.leading_zeros()) as usize
}

// Validate model-declared depths before allocating channels, including on wasm32.
fn reserve_history(
    names: &mut Vec<String>,
    additional: Option<u64>,
    expected: Option<usize>,
) -> Result<()> {
    let too_large = "Go history layout is too large.";
    let count = additional.ok_or(too_large)?;
    let width = (names.len() as u64).checked_add(count).ok_or(too_large)?;
    if expected.is_some_and(|n| n as u64 != width) {
        return Err("Go encoder options disagree with the model's input layout.".into());
    }
    let count = usize::try_from(count).map_err(|_| too_large)?;
    names.try_reserve_exact(count).map_err(|_| too_large.into())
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

const ENCODER: &str = "go-graph-v6";

/// Use KataGo's 20-point scale for both declared ranges and actual inputs.
pub(super) fn komi_channel(komi: f64) -> Option<f32> {
    let value = (komi / 20.) as f32;
    value.is_finite().then_some(value)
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
}

/// Everything the network needs before a concrete game has been drawn.
#[derive(Clone, Copy)]
pub(super) struct Shape {
    pub seats: usize,
    pub colors: usize,
    pub turns: usize,
    pub selection: bool,
}

#[cfg(all(feature = "training", not(target_arch = "wasm32")))]
pub(super) fn describe(
    shape: Shape,
    request: crate::ai::ModelRequest<'_>,
    vertices: Option<usize>,
) -> Result<Contract> {
    let input = request.encoding("go", REVISION, ENCODER, vertices)?;
    Ok(layout(shape, input)?.0)
}

fn layout(c: Shape, mut encoding: Encoding<'_>) -> Result<(Contract, VertexLayout, Context)> {
    let input = Descriptor::resolve(c, &mut encoding)?;
    let mut extras = Vec::new();
    color_fields(&mut extras, "stone", c.colors);
    extras.push("finish".into());
    let (sites, vertex) = VertexLayout::new(c.colors, &input, encoding.expected_inputs)?;
    let (context, global) = Context::new(c, &input, &extras, encoding.expected_inputs)?;
    let inputs = InputLayout { vertex, global };
    let mut ownership = vec!["neutral".into()];
    color_fields(&mut ownership, "stone", c.colors);
    color_fields(&mut ownership, "territory", c.colors);
    let (values, value_classes) = if c.seats == 1 {
        (vec!["seat.0".into()], vec![])
    } else {
        let pairs = super::pairs(c.seats)
            .map(|(a, b)| format!("pair.{a}.{b}"))
            .collect();
        (pairs, vec!["ahead".into(), "tied".into(), "behind".into()])
    };
    let outputs = OutputLayout {
        extras,
        ownership,
        values,
        value_classes,
    };
    Ok((encoding.contract(inputs, outputs), sites, context))
}

impl Config {
    fn encoder(self: &Rc<Self>, graph: Option<Vec<Vec<crate::Id>>>) -> Encoder<Go> {
        let setup = Rc::clone(self);
        let rules = Rc::clone(self);
        Encoder::new(
            "go",
            REVISION,
            ENCODER,
            move |m| matches!(m, GameConfigMatcher::Go(filter) if filter.matches(&setup, graph.as_ref())),
            move |input| rules.codec(input),
        )
    }

    fn codec(&self, encoding: Encoding<'_>) -> Result<Codec<Go>> {
        let shape = Shape {
            seats: self.rules.seat_count,
            colors: self.rules.stones.len(),
            turns: self.rules.turns.len(),
            selection: self.rules.turns.iter().any(|t| t.stones.len() > 1),
        };
        let (contract, sites, mut context) = layout(shape, encoding)?;
        context.bind(&self.rules)?;
        Ok(Codec::new(
            contract,
            move |game: &Go, p, draft| {
                let turns = &game.rules().turns;
                let turn = &turns[p.ply % turns.len()];
                let mut features = crate::ai::Features {
                    nodes: sites.encode(&p.state, turn, draft)?,
                    context: context.encode(&p.state.world, p.ply),
                };
                if sites.action_channels.is_empty() {
                    return Ok(features);
                }
                // Pair the site plane and policy extras for the same action.
                // The draft belongs to this observation only.
                let vertices = game.info.board.len();
                let history = p.state.world.history.actions(game.info.finish());
                let actions = draft.iter().rev().copied().chain(history);
                let blocks = context.action_blocks(&mut features.context);
                let slots = sites.action_channels.clone().zip(blocks);
                for ((channel, block), action) in slots.zip(actions) {
                    if action < vertices {
                        features.nodes[action * sites.stride + channel] = 1.;
                    } else {
                        *block
                            .get_mut(action - vertices)
                            .ok_or("Invalid Go action.")? = 1.;
                    }
                }
                Ok(features)
            },
            ValueHead::Absolute,
        ))
    }
}
