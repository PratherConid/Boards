//! The model chooses its applicability predicate and input descriptor independently.
mod descriptor;
mod rule_inputs;
mod score_inputs;
#[cfg(test)]
mod tests;
mod vertex;

use super::{
    config::{Counts, Rules, REVISION},
    Go, State,
};
use crate::{
    ai::{BoundEncoder, Contract, Encoder, Encoding, GameConfigMatcher, InputLayout, OutputLayout},
    Result,
};
use descriptor::{Context, Descriptor};
use std::rc::Rc;
use vertex::VertexLayout;

fn color_fields(fields: &mut Vec<String>, name: &str, count: usize) {
    fields.extend((1..=count).map(|k| format!("{name}.{k}")));
}

fn checked<T>(
    branch: &Option<Vec<T>>,
    length: usize,
    path: impl std::fmt::Display,
) -> Result<&[T]> {
    match branch {
        None => Ok(&[]),
        Some(items) if items.len() == length => Ok(items),
        _ => Err(format!("Go encoderOptions.{path} needs {length} entries.")),
    }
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

const ENCODER: &str = "go-graph-v13";

impl Go {
    pub(super) fn encoder(&self) -> Encoder<Self> {
        let program = Rc::clone(&self.program);
        let setup = Rc::clone(&self.core.rules);
        let rules = Rc::clone(&setup);
        Encoder::new(
            "go",
            REVISION,
            ENCODER,
            move |m| matches!(m, GameConfigMatcher::Go(filter) if filter.matches(&program, &setup)),
            move |input| rules.build_encoder(input),
        )
    }
}

#[cfg(all(feature = "training", not(target_arch = "wasm32")))]
pub(super) fn describe(
    rules: &[super::generator::RuleGenerator],
    request: crate::ai::ModelRequest<'_>,
    vertices: Option<usize>,
) -> Result<Contract> {
    let input = request.encoding("go", REVISION, ENCODER, vertices)?;
    let counts = Counts::capacity(rules.iter().map(|r| r.counts))?;
    let selection = rules.iter().any(|r| r.needs_selection());
    let (contract, _, context) = layout(counts, selection, input)?;
    for rule in rules {
        context.check_source(rule)?;
    }
    Ok(contract)
}

fn layout(
    c: Counts,
    selection: bool,
    mut encoding: Encoding<'_>,
) -> Result<(Contract, VertexLayout, Context)> {
    let (input, c) = Descriptor::resolve(c, selection, &mut encoding)?;
    let outputs = outputs(c, input.score_bins()?);
    let (sites, vertex) = VertexLayout::new(c.colors, &input, encoding.expected_inputs)?;
    let (context, global) = Context::new(c, &input, &outputs.extras, encoding.expected_inputs)?;
    let inputs = InputLayout { vertex, global };
    Ok((encoding.contract(inputs, outputs), sites, context))
}

fn outputs(c: Counts, score_bins: usize) -> OutputLayout {
    let mut extras = Vec::new();
    color_fields(&mut extras, "stone", c.colors);
    extras.push("finish".into());
    let mut ownership = vec!["neutral".into()];
    color_fields(&mut ownership, "stone", c.colors);
    color_fields(&mut ownership, "territory", c.colors);
    let seats: Vec<_> = (0..c.seats).map(|i| format!("seat.{i}")).collect();
    OutputLayout {
        extras,
        ownership,
        pairwise_ahead: crate::ai::pairwise::channels(c.seats),
        utilities: if c.seats == 1 { vec![] } else { seats.clone() },
        score_bins,
        occupancy_colors: c.colors,
        scores: seats,
    }
}

impl Rules {
    fn build_encoder(&self, encoding: Encoding<'_>) -> Result<BoundEncoder<Go>> {
        let selection = self.turns.iter().any(|t| t.stones.len() > 1);
        let (contract, sites, mut context) = layout(self.counts, selection, encoding)?;
        let model = &contract.layout.outputs;
        let local = (self.counts.seats != model.scores.len()
            || self.counts.colors != model.occupancy_colors)
            .then(|| outputs(self.counts, model.score_bins));
        context.bind(self)?;
        let decode = |prediction: crate::ai::Prediction| {
            let points = prediction.scores.ok_or("Go requires seat scores.")?;
            Ok(crate::ai::Forecast {
                pairwise_ahead: prediction.pairwise_ahead.unwrap_or_default(),
                scores: crate::ai::ScoreForecast::Predicted {
                    points: points.into_iter().map(f64::from).collect(),
                    margins: prediction.score_margin_distribution.unwrap_or_default(),
                },
            })
        };
        let encode = move |game: &Go,
                           p: &crate::game::Position<State>,
                           draft: &[usize],
                           binding: &crate::ai::OutputBinding| {
            let turns = &game.rules().turns;
            let phase = p.ply % turns.len();
            let mut features = crate::ai::Features {
                nodes: sites.encode(&p.state, &turns[phase], draft)?,
                context: context.encode(&p.state.world, phase),
            };
            if sites.action_channels.is_empty() {
                return Ok(features);
            }
            // Pair the site plane and policy extras for the same action.
            // The draft belongs to this observation only.
            let vertices = game.core.info.board.len();
            let history = p.state.world.history.actions(game.core.info.finish());
            let actions = draft.iter().rev().copied().chain(history);
            let blocks = context.action_blocks(&mut features.context);
            let slots = sites.action_channels.clone().zip(blocks);
            for ((channel, block), action) in slots.zip(actions) {
                if action < vertices {
                    features.nodes[action * sites.stride + channel] = 1.;
                } else {
                    block[binding.extras.slot(action - vertices)?] = 1.;
                }
            }
            Ok(features)
        };
        BoundEncoder::new(contract, local, encode, decode)
    }
}
