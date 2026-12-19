//! Sparse Go observations. Color channels refer to the configured stone
//! numbers. Seat channels always use stable seat order, even on a bonus turn.
mod rules;
#[cfg(test)]
mod tests;

use super::{Go, State};
use crate::{
    ai::{Codec, Encoder, Encoding, Features, Layout, ValueHead},
    game::Position,
    Result,
};
use serde_json::{json, Value};

fn color_fields(fields: &mut Vec<String>, name: &str, count: usize) {
    fields.extend((1..=count).map(|k| format!("{name}.{k}")));
}

struct Channels {
    group: usize,
    liberties: usize,
    selected: usize,
    legal: usize,
    past: usize,
    stride: usize,
}

fn occupancy_fields(names: &mut Vec<String>, name: &str, colors: usize) {
    color_fields(names, name, colors);
    names.push(format!("{name}.empty"));
}

impl Channels {
    fn new(names: &mut Vec<String>, colors: usize, encoding: &Encoding<'_>) -> Result<Self> {
        let steps = if encoding.options.is_empty() {
            0
        } else {
            encoding
                .options
                .get("pastOccu")
                .filter(|_| encoding.options.len() == 1)
                .and_then(Value::as_u64)
                .filter(|&n| n > 0)
                .ok_or("Go encoder options must be empty or specify a positive integer pastOccu.")?
        };
        occupancy_fields(names, "stoneOccupancy", colors);
        let legal = names.len();
        color_fields(names, "legal", colors);
        let mut scalar = |name: &str| {
            names.push(name.into());
            names.len() - 1
        };
        let group = scalar("logGroup");
        let liberties = scalar("logLiberties");
        let selected = scalar("selected");
        let past = names.len();
        // Check the declared width before allocating names or narrowing to a
        // host index. Even an oversized model gets the same check on wasm32.
        let width = steps
            .checked_mul((colors + 1) as u64)
            .and_then(|n| n.checked_add(past as u64))
            .ok_or("Go occupancy layout is too large.")?;
        if encoding
            .expected_layout()
            .is_some_and(|layout| layout.vertex.len() as u64 != width)
        {
            return Err("Go pastOccu disagrees with the model's vertex channels.".into());
        }
        let stride = usize::try_from(width).map_err(|_| "Go occupancy layout is too large.")?;
        names
            .try_reserve_exact(stride - past)
            .map_err(|_| "Go occupancy layout is too large.")?;
        for k in 1..=steps {
            occupancy_fields(names, &format!("pastOccupancy.{k}"), colors);
        }
        Ok(Self {
            group,
            liberties,
            selected,
            legal,
            past,
            stride,
        })
    }

    // Every block uses the same color order, including empty as the final
    // channel. A request before the opening repeats the actual initial board.
    fn occupancy(&self, nodes: &mut [f32], world: &super::World, colors: usize) {
        let mut boards = world.history.boards();
        let mut cells = world.cells();
        for offset in std::iter::once(0).chain((self.past..self.stride).step_by(colors + 1)) {
            cells = boards.next().unwrap_or(cells);
            for (row, &color) in nodes.chunks_exact_mut(self.stride).zip(cells) {
                let channel = if color == 0 {
                    colors
                } else {
                    color as usize - 1
                };
                row[offset + channel] = 1.;
            }
        }
    }
}

impl Go {
    fn model_config(&self) -> Value {
        let c = &self.config;
        let mut rules = json!(c);
        let map = rules.as_object_mut().unwrap();
        map.remove("cleg");
        map.remove("stones");
        map.insert("stoneCount".into(), json!(c.stones.len()));
        if c.setup.iter().all(|&x| x == 0) {
            map.remove("setup");
        }
        // These fields are sets. Offered stones, turns and IDs are ordered.
        for row in map["stoneOwners"].as_array_mut().unwrap() {
            row.as_array_mut().unwrap().sort_by_key(Value::as_u64);
        }
        for turn in map["turns"].as_array_mut().unwrap() {
            for key in ["protected", "friendly"] {
                turn[key].as_array_mut().unwrap().sort_by_key(Value::as_u64);
            }
        }
        let board = match &c.program {
            Some(tokens) => json!({"cleg": tokens}),
            None => json!({"neighbors": self.info.board.neighbors}),
        };
        json!({"board":board,"rules":rules})
    }

    pub(super) fn encoder(&self) -> Encoder<Self> {
        Encoder::new(self, "go-graph-v2", self.model_config(), Self::codec)
    }

    fn codec(&self, encoding: Encoding<'_>) -> Result<Codec<Self>> {
        let c = &self.config;
        let colors = c.stones.len();
        let mut vertex = vec![];
        let channels = Channels::new(&mut vertex, colors, &encoding)?;
        let mut global = ["logSize", "passFraction", "canPass", "choosingColor"]
            .map(String::from)
            .to_vec();
        global.extend((0..c.turns.len()).map(|i| format!("turn.{i}")));
        for s in 0..c.seat_count {
            global.extend([
                format!("actor.{s}"),
                format!("logCaptures.{s}"),
                format!("resigned.{s}"),
            ]);
        }
        self.budget_names(&mut global);
        let constants = self.rule_channels(&mut global);
        let mut extras = Vec::new();
        color_fields(&mut extras, "stone", colors);
        extras.push("finish".into());
        let mut ownership = vec!["neutral".into()];
        color_fields(&mut ownership, "stone", colors);
        color_fields(&mut ownership, "territory", colors);
        let layout = Layout {
            vertex,
            global,
            extras,
            ownership,
            values: (0..c.seat_count).map(|s| format!("seat.{s}")).collect(),
        };
        Ok(Codec::new(
            encoding.contract(layout),
            move |game: &Go, position, draft| {
                let mut features = game.encode(position, draft, &channels)?;
                features.context.extend_from_slice(&constants);
                Ok(features)
            },
            ValueHead::Seats,
        ))
    }

    fn encode(
        &self,
        p: &Position<State>,
        draft: &[usize],
        channels: &Channels,
    ) -> Result<Features> {
        let c = &self.config;
        let w = &p.state.world;
        let stride = channels.stride;
        let len = stride
            .checked_mul(w.cells().len())
            .ok_or("Go input is too large.")?;
        let mut nodes = vec![0.; len];
        channels.occupancy(&mut nodes, w, c.stones.len());
        let bit = |flag: bool| u8::from(flag) as f32;
        for (i, x) in nodes.chunks_exact_mut(stride).enumerate() {
            if let Some(group) = w.board.group_at(i) {
                x[channels.group] = log(group.members.len());
                x[channels.liberties] = log(group.liberties.len());
            }
            x[channels.selected] = bit(draft.first() == Some(&i));
        }
        for m in &p.state.legal.placements {
            nodes[m.site() * stride + channels.legal + m.color_index()] = 1.;
        }
        let mut context = vec![
            log(w.cells().len()),
            w.passes as f32 / c.turns.len() as f32,
            bit(p.state.legal.pass_allowed),
            bit(!draft.is_empty()),
        ];
        context.extend((0..c.turns.len()).map(|i| bit(i == p.ply % c.turns.len())));
        for s in 0..c.seat_count {
            context.extend([
                bit(s == p.actor.index()),
                log(w.captures[s]),
                bit(w.resigned.contains(&s.into())),
            ]);
        }
        self.budget_values(&mut context, w, p.ply);
        Ok(Features { nodes, context })
    }
}

fn log(n: usize) -> f32 {
    libm::log1pf(n as f32)
}
