use super::*;
use crate::ai::{
    BoundEncoder, Encoder, Encoding, Features, GameConfigMatcher, InputLayout, OutputLayout,
};

// A single declaration fixes both the encoded order and the public names.
macro_rules! channels {
    ($($field:ident => $name:literal),+ $(,)?) => {
        enum Channel { $($field),+ }
        const CHANNELS: &[&str] = &[$($name),+];
    }
}
channels! {
    Own => "own",
    Opponent => "opponent",
    Empty => "empty",
    Legal => "legal",
    Reply => "reply",
    Corner => "corner",
    Edge => "edge",
    Exposed => "exposed",
    ExposedDiagonal => "exposedDiagonal",
    OwnCornerNeighbor => "ownCornerNeighbor",
    OpponentCornerNeighbor => "opponentCornerNeighbor",
    AdjacentOwn => "adjacentOwn",
    AdjacentOpponent => "adjacentOpponent",
    AdjacentEmpty => "adjacentEmpty",
    Quarter => "quarter",
    FlipsUpTo12 => "flipsUpTo12",
}

impl Othello {
    const ENCODER: &'static str = "othello-v2";

    /// The channel layout is the same for every width and height.
    #[cfg(all(feature = "training", not(target_arch = "wasm32")))]
    pub(in crate::othello) fn describe(
        request: crate::ai::ModelRequest<'_>,
    ) -> Result<crate::ai::Contract> {
        let encoding = request.encoding(GameId::Othello.into(), REVISION, Self::ENCODER, None)?;
        Ok(Self::build_encoder(encoding)?.contract)
    }

    pub(super) fn encoder(&self) -> Encoder<Self> {
        let grid = self.grid;
        Encoder::new(
            self.info.id.into(),
            self.info.version,
            Self::ENCODER,
            move |m| matches!(m, GameConfigMatcher::Othello(filter) if filter.matches(grid)),
            Self::build_encoder,
        )
    }

    fn build_encoder(encoding: Encoding<'_>) -> Result<BoundEncoder<Self>> {
        if !encoding.options.is_empty() {
            return Err("The Othello encoder takes no options.".into());
        }
        let inputs = InputLayout {
            vertex: CHANNELS.iter().map(|&name| name.into()).collect(),
            // Vertex features describe the actor, pairwiseAhead always compares seats 0 and 1.
            global: vec!["actor".into()],
        };
        let outputs = OutputLayout {
            extras: vec!["finish".into()],
            pairwise_ahead: crate::ai::pairwise::channels(2),
            utilities: vec![],
            score_bins: 0,
            scores: vec![],
            occupancy_colors: 2,
            ownership: vec![],
        };
        BoundEncoder::new(
            encoding.contract(inputs, outputs),
            None,
            |game: &Self, position, draft, _| game.encode(position, draft),
            |prediction| {
                Ok(crate::ai::Forecast::pairs(
                    prediction
                        .pairwise_ahead
                        .ok_or("Othello requires pairwiseAhead.")?,
                ))
            },
        )
    }

    pub(crate) fn encode(&self, p: &Position<Discs>, prefix: &[usize]) -> Result<Features> {
        if !prefix.is_empty() {
            return Err("Othello requires an empty decision prefix.".into());
        }
        let cells = &p.state.cells;
        let own = p.actor.value() + 1;
        let phase = (4 * (p.state.scores[0] + p.state.scores[1]) / cells.len()) as i8;
        let mut features = Vec::with_capacity(cells.len() * CHANNELS.len());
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
            let mut row = [0.; CHANNELS.len()];
            row[Channel::Own as usize] = f32::from(i8::from(disc == own));
            row[Channel::Opponent as usize] = f32::from(i8::from(disc == 3 - own));
            row[Channel::Empty as usize] = f32::from(i8::from(disc == 0));
            row[Channel::Legal as usize] = f32::from(i8::from(flips > 0));
            row[Channel::Reply as usize] = f32::from(i8::from(reply));
            row[Channel::Corner as usize] = f32::from(i8::from(dx == 0 && dy == 0));
            row[Channel::Edge as usize] = f32::from(i8::from(dx.min(dy) == 0));
            row[Channel::Exposed as usize] = f32::from(i8::from(danger));
            row[Channel::ExposedDiagonal as usize] = f32::from(i8::from(danger && dx == dy));
            row[Channel::OwnCornerNeighbor as usize] =
                f32::from(i8::from(near && cells[corner] == own));
            row[Channel::OpponentCornerNeighbor as usize] =
                f32::from(i8::from(near && cells[corner] == 3 - own));
            row[Channel::AdjacentOwn as usize] = f32::from(adjacent[own as usize]);
            row[Channel::AdjacentOpponent as usize] = f32::from(adjacent[3 - own as usize]);
            row[Channel::AdjacentEmpty as usize] = f32::from(adjacent[0]);
            row[Channel::Quarter as usize] = f32::from(phase);
            row[Channel::FlipsUpTo12 as usize] = f32::from(flips.min(12) as i8);
            features.extend(row);
        }
        Ok(Features {
            nodes: features,
            context: vec![p.actor.index() as f32],
        })
    }
}
