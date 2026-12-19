//! Resolve the Go vertex channels once per codec. All draws for a model use
//! its saved bound, even when their Cleg programs produce different sizes.
use super::{bits, clamp_scale, color_fields, Descriptor, Layout, Result, State};
use crate::go::{
    config::{Config, Turn},
    World,
};
use std::ops::Range;

pub(super) struct VertexLayout {
    colors: usize,
    legal: usize,
    liberty: Range<usize>,
    group_size: usize,
    group_scale: f32,
    selected: Option<usize>,
    past: usize,
    stride: usize,
}

fn occupancy_fields(names: &mut Vec<String>, name: &str, colors: usize) {
    color_fields(names, name, colors);
    names.push(format!("{name}.empty"));
}

impl VertexLayout {
    pub(super) fn new(
        c: &Config,
        input: &Descriptor,
        expected: Option<&Layout>,
    ) -> Result<(Self, Vec<String>)> {
        let colors = c.stones.len();
        let bound = input.n_bound;
        let steps = input.past_occu.unwrap_or(0);
        let mut names = vec![];
        occupancy_fields(&mut names, "stoneOccupancy", colors);
        let legal = names.len();
        color_fields(&mut names, "legal", colors);
        let liberty = names.len()..names.len() + bits(bound);
        names.extend((0..liberty.len()).map(|k| format!("liberty.{k}")));
        let group_size = names.len();
        names.push("groupSize".into());
        // Boards asks for a site, then a color only when a turn offers
        // several. Ordinary Go never needs a draft channel.
        let selected = c.turns.iter().any(|t| t.stones.len() > 1).then(|| {
            names.push("selected".into());
            names.len() - 1
        });
        let past = names.len();
        // Check the declared width before allocating history or narrowing to
        // a host index, including when loading a model on wasm32.
        let width = steps
            .checked_mul((colors + 1) as u64)
            .and_then(|n| n.checked_add(past as u64))
            .ok_or("Go occupancy layout is too large.")?;
        if expected.is_some_and(|layout| layout.vertex.len() as u64 != width) {
            return Err("Go encoder options disagree with the model's vertex channels.".into());
        }
        let stride = usize::try_from(width).map_err(|_| "Go occupancy layout is too large.")?;
        names
            .try_reserve_exact(stride - past)
            .map_err(|_| "Go occupancy layout is too large.")?;
        for k in 1..=steps {
            occupancy_fields(&mut names, &format!("pastOccupancy.{k}"), colors);
        }
        let layout = Self {
            colors,
            legal,
            liberty,
            group_size,
            group_scale: 1. / bound as f32,
            selected,
            past,
            stride,
        };
        Ok((layout, names))
    }

    // Before the opening, repeat the actual initial board.
    fn occupancy(&self, nodes: &mut [f32], world: &World) {
        let mut boards = world.history.boards();
        let mut cells = world.cells();
        for offset in std::iter::once(0).chain((self.past..self.stride).step_by(self.colors + 1)) {
            cells = boards.next().unwrap_or(cells);
            for (row, &color) in nodes.chunks_exact_mut(self.stride).zip(cells) {
                let channel = if color == 0 {
                    self.colors
                } else {
                    color as usize - 1
                };
                row[offset + channel] = 1.;
                if offset == 0 && color == 0 {
                    // Goes assigns zero liberties to an empty site. All ramps start at one.
                    row[self.liberty.clone()].fill(1.);
                }
            }
        }
    }

    fn groups(&self, nodes: &mut [f32], world: &World, turn: &Turn) {
        for group in world.board.groups() {
            let base = group.root().index() * self.stride;
            let count = turn.liberty_count(group, world.cells());
            for (k, value) in self
                .liberty
                .clone()
                .zip(clamp_scale(count as u64, self.liberty.len()))
            {
                nodes[base + k] = value;
            }
            nodes[base + self.group_size] = group.members.len() as f32 * self.group_scale;
            for member in &group.members[1..] {
                nodes.copy_within(
                    base + self.liberty.start..=base + self.group_size,
                    member.index() * self.stride + self.liberty.start,
                );
            }
        }
    }

    pub(super) fn encode(&self, state: &State, turn: &Turn, draft: &[usize]) -> Result<Vec<f32>> {
        let len = self
            .stride
            .checked_mul(state.world.cells().len())
            .ok_or("Go input is too large.")?;
        let mut nodes = vec![0.; len];
        self.occupancy(&mut nodes, &state.world);
        self.groups(&mut nodes, &state.world, turn);
        for m in &state.legal.placements {
            nodes[m.site() * self.stride + self.legal + m.color_index()] = 1.;
        }
        if let (Some(selected), Some(&site)) = (self.selected, draft.first()) {
            if site >= state.world.cells().len() {
                return Err("Go selection is outside the board.".into());
            }
            nodes[site * self.stride + selected] = 1.;
        }
        Ok(nodes)
    }
}
