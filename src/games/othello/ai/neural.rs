use super::*;
use crate::ai::{Codec, Contract, Features, Layout, Prediction};

impl Othello {
    pub(super) fn codec(&self) -> Codec<Self> {
        let layout = Layout {
            vertex: [
                "own",
                "opponent",
                "empty",
                "legal",
                "reply",
                "corner",
                "edge",
                "exposed",
                "exposedDiagonal",
                "ownCornerNeighbor",
                "opponentCornerNeighbor",
                "adjacentOwn",
                "adjacentOpponent",
                "adjacentEmpty",
                "quarter",
                "flipsUpTo12",
            ]
            .map(String::from)
            .into(),
            global: vec![],
            extras: vec!["finish".into()],
            values: vec!["actor".into()],
            ownership: vec![],
        };
        let contract = Contract::new(self.info(), "othello-v1", layout, serde_json::json!({}));
        Codec::new(contract, Self::encode, Self::decode_prediction)
    }

    pub(crate) fn encode(&self, p: &Position<Discs>, prefix: &[usize]) -> Result<Features> {
        if !prefix.is_empty() {
            return Err("Othello requires an empty decision prefix.".into());
        }
        let cells = &p.state.cells;
        let own = p.actor.value() + 1;
        let phase = (4 * (p.state.scores[0] + p.state.scores[1]) / cells.len()) as i8;
        let mut features = Vec::with_capacity(cells.len() * 16);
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
            features.extend(
                [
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
                ]
                .map(f32::from),
            );
        }
        Ok(Features {
            nodes: features,
            context: vec![],
        })
    }

    pub(super) fn decode_prediction(
        &self,
        p: &Position<Discs>,
        actions: &[usize],
        prediction: &Prediction,
    ) -> Result<Evaluation> {
        // Othello has two opposing seats and one policy slot per vertex.
        // Forced passes never reach the network.
        let first = if p.actor.index() == 0 {
            prediction.values[0]
        } else {
            -prediction.values[0]
        };
        let logits = prediction.masked(actions)?;
        Ok(Evaluation {
            values: vec![first, -first],
            logits,
        })
    }
}
