use super::*;
use crate::ai::{Evaluate, Evaluation, ModelSpec, Prediction};

impl Othello {
    fn distances(&self, i: usize) -> (usize, usize, usize) {
        let Grid { width, height } = self.grid;
        let x = i % width;
        let y = i / width;
        let corner = if x < width / 2 { 0 } else { width - 1 }
            + if y < height / 2 {
                0
            } else {
                (height - 1) * width
            };
        (x.min(width - 1 - x), y.min(height - 1 - y), corner)
    }

    /// A corner is stable. Adjacent squares are liabilities only while it is empty.
    fn square_weight(&self, cells: &[u64], i: usize) -> f32 {
        let (dx, dy, corner) = self.distances(i);
        if dx == 0 && dy == 0 {
            return 3.0;
        }
        if dx <= 1 && dy <= 1 && cells[corner] == 0 {
            return if dx == dy { -1.8 } else { -0.9 };
        }
        if dx == 0 || dy == 0 {
            0.45
        } else {
            0.0
        }
    }
}

impl Evaluate for Othello {
    const MODEL: Option<ModelSpec> = Some(ModelSpec {
        name: "Othello neural network",
        encoder: "othello-v1",
        bundled: include_str!("model.json"),
    });

    fn encode(&self, p: &Position<Discs>, prefix: &[usize]) -> Result<crate::ai::Input> {
        if !prefix.is_empty() {
            return Err("Othello requires an empty decision prefix.".into());
        }
        let cells = &p.state.cells;
        let own = p.actor.value() + 1;
        let phase = (4 * (p.state.scores[0] + p.state.scores[1]) / cells.len()) as i8;
        let mut features = Vec::with_capacity(cells.len());
        for (i, &disc) in cells.iter().enumerate() {
            let (dx, dy, corner) = self.distances(i);
            let near = dx.max(dy) == 1;
            let danger = near && cells[corner] == 0;
            let mut adjacent = [0i8; 3];
            for j in compass().filter_map(|d| self.grid.step(i, d)) {
                adjacent[cells[j] as usize] += 1;
            }
            let flips = if disc == 0 {
                self.captures(cells, i, own).map(|(_, n)| n).sum::<usize>()
            } else {
                0
            };
            let reply = disc == 0 && self.captures(cells, i, 3 - own).next().is_some();
            features.push([
                i8::from(disc == own),
                i8::from(disc == 3 - own),
                i8::from(disc == 0),
                i8::from(flips > 0),
                i8::from(reply),
                i8::from(dx == 0 && dy == 0),
                i8::from(dx.min(dy) == 0),
                i8::from(danger),
                i8::from(danger && dx == dy),
                i8::from(near && cells[corner] == own),
                i8::from(near && cells[corner] == 3 - own),
                adjacent[own as usize],
                adjacent[3 - own as usize],
                adjacent[0],
                phase,
                flips.min(12) as i8,
            ]);
        }
        Ok(features)
    }

    fn decode_prediction(
        &self,
        p: &Position<Discs>,
        actions: &[usize],
        prediction: &Prediction,
    ) -> Result<Evaluation> {
        // Othello has two opposing seats and one policy slot per vertex.
        // Forced passes never reach the network.
        let first = if p.actor.index() == 0 {
            prediction.value
        } else {
            -prediction.value
        };
        let logits = actions
            .iter()
            .map(|&i| {
                prediction
                    .logits
                    .get(i)
                    .copied()
                    .ok_or_else(|| "Model does not cover this action.".to_string())
            })
            .collect::<Result<_>>()?;
        Ok(Evaluation {
            values: vec![first, -first],
            logits,
        })
    }

    fn heuristic(&self, p: &Position<Discs>, _: &[usize], actions: &[usize]) -> Evaluation {
        let s = &p.state;
        let phase = (s.scores[0] + s.scores[1]) as f32 / s.cells.len() as f32;
        let mut advantage = 0.;
        let mut mobility = [0i32; 2];
        let seat = p.actor.index();
        mobility[seat] = s.legal.len() as i32;
        for (i, &disc) in s.cells.iter().enumerate() {
            if disc == 0 {
                if self.captures(&s.cells, i, 2 - seat as u64).next().is_some() {
                    mobility[1 - seat] += 1;
                }
                continue;
            }
            let weight = self.square_weight(&s.cells, i);
            advantage += if disc == 1 { weight } else { -weight };
        }
        let material = s.scores[0] as f32 - s.scores[1] as f32;
        let lead = advantage * 0.18
            + (mobility[0] - mobility[1]) as f32 * 0.07
            + material * (phase.powi(5) * 0.11 - 0.01);
        Evaluation::duel(
            lead,
            actions
                .iter()
                .map(|&i| self.square_weight(&s.cells, i))
                .collect(),
        )
    }
}
