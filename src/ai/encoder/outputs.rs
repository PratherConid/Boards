//! The concrete game's channels are an ordered subset of the model's.
//! Use the same indices to gather predictions and scatter supervision.
use super::{OutputLayout, Prediction, Result};

pub(crate) struct Axis {
    width: usize,
    slots: Vec<usize>,
}

impl Axis {
    fn named(local: &[String], model: &[String]) -> Result<Self> {
        let mut names = model.iter().enumerate();
        let mut slots = Vec::with_capacity(local.len());
        for name in local {
            let (i, _) = names
                .find(|(_, item)| *item == name)
                .ok_or_else(|| format!("Missing or out-of-order model channel {name}."))?;
            slots.push(i);
        }
        Ok(Self {
            width: model.len(),
            slots,
        })
    }

    pub fn slot(&self, index: usize) -> Result<usize> {
        self.slots
            .get(index)
            .copied()
            .ok_or_else(|| "Invalid game channel index.".into())
    }

    // Every slot is at or after its destination, so gathering can reuse
    // the allocation that arrived from the prediction port.
    fn gather(&self, values: &mut Vec<f32>, stride: usize) {
        if self.slots.len() == self.width {
            return;
        }
        for (i, &slot) in self.slots.iter().enumerate() {
            values.copy_within(slot * stride..(slot + 1) * stride, i * stride);
        }
        values.truncate(self.slots.len() * stride);
    }

    fn project(&self, values: &mut Option<Vec<f32>>, stride: usize) {
        if self.slots.is_empty() {
            *values = None;
        } else if let Some(values) = values {
            self.gather(values, stride);
        }
    }
}

/// A model can serve several game layouts in one batch. Only this binding
/// knows which slots belong to the game. Search and records keep local IDs.
pub(crate) struct OutputBinding {
    pub extras: Axis,
    pub pairs: Axis,
    pub scores: Axis,
    #[cfg(all(feature = "training", not(target_arch = "wasm32")))]
    pub utilities: Axis,
    #[cfg(all(feature = "training", not(target_arch = "wasm32")))]
    pub ownership: Axis,
    #[cfg(all(feature = "training", not(target_arch = "wasm32")))]
    pub occupancy: Axis,
}

impl OutputBinding {
    pub(super) fn new(local: &OutputLayout, model: &OutputLayout) -> Result<Self> {
        if local.occupancy_colors > model.occupancy_colors || local.score_bins != model.score_bins {
            return Err("Incompatible occupancy or score dimensions.".into());
        }
        Ok(Self {
            extras: Axis::named(&local.extras, &model.extras)?,
            pairs: Axis::named(&local.pairwise_ahead, &model.pairwise_ahead)?,
            scores: Axis::named(&local.scores, &model.scores)?,
            #[cfg(all(feature = "training", not(target_arch = "wasm32")))]
            utilities: Axis::named(&local.utilities, &model.utilities)?,
            #[cfg(all(feature = "training", not(target_arch = "wasm32")))]
            ownership: Axis::named(&local.ownership, &model.ownership)?,
            #[cfg(all(feature = "training", not(target_arch = "wasm32")))]
            occupancy: Axis {
                width: 1 + model.occupancy_colors,
                slots: (0..=local.occupancy_colors).collect(),
            },
        })
    }

    pub(super) fn project(&self, prediction: &mut Prediction, bins: usize) {
        self.extras.gather(&mut prediction.extras, 1);
        self.pairs.project(&mut prediction.pairwise_ahead, 3);
        self.pairs
            .project(&mut prediction.score_margin_distribution, bins);
        self.scores.project(&mut prediction.scores, 1);
    }
}

#[cfg(all(feature = "training", not(target_arch = "wasm32")))]
impl Axis {
    pub fn len(&self) -> usize {
        self.slots.len()
    }

    pub fn width(&self) -> usize {
        self.width
    }

    pub fn slots(&self) -> &[usize] {
        &self.slots
    }
}
