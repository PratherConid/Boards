//! Sparse Go observations. Color channels refer to the configured stone
//! numbers. Seat channels always use stable seat order, even on a bonus turn.
mod rules;
#[cfg(test)]
mod tests;

use super::{Go, State};
use crate::{
    ai::{Codec, Contract, Evaluation, Features, Layout, Prediction},
    game::Position,
    Result,
};
use serde_json::{json, Value};

fn color_fields(fields: &mut Vec<String>, name: &str, count: usize) {
    fields.extend((1..=count).map(|k| format!("{name}.{k}")));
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

    pub(super) fn codec(&self) -> Codec<Self> {
        let c = &self.config;
        let colors = c.stones.len();
        let mut vertex = vec!["logGroup".into(), "logLiberties".into(), "selected".into()];
        for name in ["occupied", "previous", "twoAgo", "legal"] {
            color_fields(&mut vertex, name, colors);
        }
        let mut global = [
            "logSize",
            "passFraction",
            "canPass",
            "choosingColor",
            "hasPrevious",
            "hasTwoAgo",
        ]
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
        let contract = Contract::new(&self.info, "go-graph-v1", layout, self.model_config());
        Codec::new(
            contract,
            move |game: &Go, position, draft| {
                let mut features = game.encode(position, draft)?;
                features.context.extend_from_slice(&constants);
                Ok(features)
            },
            Self::decode_prediction,
        )
    }

    fn encode(&self, p: &Position<State>, draft: &[usize]) -> Result<Features> {
        let c = &self.config;
        let w = &p.state.world;
        let colors = c.stones.len();
        let stride = 3 + 4 * colors;
        let mut nodes = vec![0.; stride * w.cells().len()];
        let bit = |flag: bool| u8::from(flag) as f32;
        for (i, x) in nodes.chunks_exact_mut(stride).enumerate() {
            if let Some(group) = w.board.group_at(i) {
                x[0] = log(group.members.len());
                x[1] = log(group.liberties.len());
                x[3 + group.color as usize - 1] = 1.;
            }
            x[2] = bit(draft.first() == Some(&i));
            for (k, cells) in w.recent.iter().enumerate() {
                let color = cells.as_ref().map_or(0, |cells| cells[i]);
                if color != 0 {
                    x[3 + (k + 1) * colors + color as usize - 1] = 1.;
                }
            }
        }
        for m in &p.state.legal.placements {
            nodes[m.site() * stride + 3 + 3 * colors + m.color_index()] = 1.;
        }
        let mut context = vec![
            log(w.cells().len()),
            w.passes as f32 / c.turns.len() as f32,
            bit(p.state.legal.pass_allowed),
            bit(!draft.is_empty()),
            bit(w.recent[0].is_some()),
            bit(w.recent[1].is_some()),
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

    fn decode_prediction(
        &self,
        _: &Position<State>,
        actions: &[usize],
        prediction: &Prediction,
    ) -> Result<Evaluation> {
        Ok(Evaluation {
            logits: prediction.masked(actions)?,
            values: prediction.values.clone(),
        })
    }
}

fn log(n: usize) -> f32 {
    libm::log1pf(n as f32)
}
