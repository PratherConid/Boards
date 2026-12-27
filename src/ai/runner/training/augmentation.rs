//! Independent random streams for each augmentation, separate from replay sampling.
use super::{runner::learner::GridTransform, settings::Settings, Result};
use crate::{ai::tensors::StaticInputs, game::Sampler};
use sha2::{Digest, Sha256};

fn stream(name: &[u8], seed: u64, step: usize) -> Sampler {
    let digest = Sha256::new()
        .chain_update(name)
        .chain_update(seed.to_le_bytes())
        .chain_update((step as u64).to_le_bytes())
        .finalize();
    Sampler(u64::from_le_bytes(digest[..8].try_into().unwrap()))
}

pub(super) struct Augmenter<'a> {
    sides: &'a [usize],
    orientation: Option<Sampler>,
    translation: Option<Sampler>,
}

impl Settings {
    pub(super) fn augmenter(&self, step: usize) -> Result<Option<Augmenter<'_>>> {
        let options = self.training.grid_augmentation;
        if !options.enabled() {
            return Ok(None);
        }
        let grid = self.grid.as_ref().ok_or("Missing training grid.")?;
        Ok(Some(Augmenter {
            sides: &grid.side_lens,
            orientation: options
                .orientation
                .then(|| stream(b"grid-orientation-v1", self.seed, step)),
            translation: options
                .translation
                .then(|| stream(b"grid-translation-v1", self.seed, step)),
        }))
    }
}

impl Augmenter<'_> {
    /// All prefix rows of this draw share one transform. Drawing the same
    /// decision again makes a fresh choice, even within this batch.
    pub(super) fn for_decision(
        &mut self,
        topology: &StaticInputs,
        rows: usize,
    ) -> Result<impl Iterator<Item = GridTransform>> {
        let StaticInputs::Grid(input) = topology else {
            return Err("Grid augmentation requires grid inputs.".into());
        };
        let mut order = (0..self.sides.len()).collect::<Vec<_>>();
        let mut flips = vec![false; order.len()];
        if let Some(rng) = &mut self.orientation {
            // Shuffle within each group of equal-length grid axes.
            for (i, flip) in flips.iter_mut().enumerate() {
                let same = (i..order.len()).filter(|&j| self.sides[j] == self.sides[i]);
                order.swap(i, rng.choose(same)?);
                *flip = rng.index(2) == 1;
            }
        }

        // Place the zero-based box first. Orienting the grid then maps these
        // placements bijectively to all placements of the oriented box.
        let mut offset = 0;
        if let Some(rng) = &mut self.translation {
            for (&side, width) in self.sides.iter().zip(input.extent).rev() {
                offset = offset * side + rng.index(side - width + 1);
            }
        }
        let transform = GridTransform {
            order,
            flips,
            offset,
        };
        Ok(std::iter::repeat_n(transform, rows))
    }
}

#[test]
fn each_draw_gets_independent_orientation_and_placement() {
    use crate::graph::{Graph, Vertex};
    use serde_json::json;
    use std::collections::BTreeSet;

    let mut data = serde_json::from_str::<serde_json::Value>(include_str!(
        "../../../../training/go-cnn-run.json"
    ))
    .unwrap();
    data["seed"] = json!(2301);
    data["grid"] = json!({"sideLens":[3, 4, 3]});
    data["training"]["gridAugmentation"] = json!({"translation":true, "orientation":true});
    let mut settings = Settings::from_config(data).unwrap();
    let board = Graph::new(
        [[0., 0., 0.], [1., 3., 1.]]
            .into_iter()
            .map(|p| Vertex {
                label: format!("{p:?}"),
                position: p.to_vec(),
            })
            .collect(),
        vec![[0, 1]],
    )
    .unwrap();
    let input = StaticInputs::new(&board, settings.grid.as_ref()).unwrap();
    let sample = |settings: &Settings| {
        let mut augmenter = settings.augmenter(7).unwrap().unwrap();
        (0..32)
            .flat_map(|_| augmenter.for_decision(&input, 2).unwrap())
            .collect::<Vec<_>>()
    };
    let both = sample(&settings);
    assert_eq!(sample(&settings), both);
    assert_eq!(both.len(), 64);
    assert!(both.as_chunks::<2>().0.iter().all(|[a, b]| a == b));
    assert!(both.iter().all(|t| t.order[1] == 1));
    assert!(both.iter().any(|t| t.order != both[0].order));
    assert!(both.iter().any(|t| t.flips != both[0].flips));
    assert_eq!(
        both.iter().map(|t| t.offset).collect::<BTreeSet<_>>(),
        BTreeSet::from([0, 1, 12, 13])
    );

    settings.training.grid_augmentation.orientation = false;
    for (t, original) in sample(&settings).iter().zip(&both) {
        assert_eq!(t.offset, original.offset);
        assert_eq!(t.order, [0, 1, 2]);
        assert_eq!(t.flips, [false; 3]);
    }
    settings.training.grid_augmentation.orientation = true;
    settings.training.grid_augmentation.translation = false;
    for (t, original) in sample(&settings).iter().zip(&both) {
        assert_eq!(t.offset, 0);
        assert_eq!(t.order, original.order);
        assert_eq!(t.flips, original.flips);
    }
}
