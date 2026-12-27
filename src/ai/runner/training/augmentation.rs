//! Sample a grid transform without consuming the replay sampler's stream.
use super::{
    runner::{game_record::Pick, learner::GridTransform},
    settings::Settings,
    Result,
};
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

impl Settings {
    pub(super) fn grid_transform(
        &self,
        step: usize,
        rows: &[Pick],
    ) -> Result<Option<GridTransform>> {
        let options = self.training.grid_augmentation;
        if !options.enabled() {
            return Ok(None);
        }
        let grid = self.grid.as_ref().ok_or("Missing training grid.")?;
        let sides = &grid.side_lens;
        let mut order = (0..sides.len()).collect::<Vec<_>>();
        let mut flips = Vec::new();
        if options.orientation {
            let mut rng = stream(b"grid-orientation-v1", self.seed, step);
            // PyTorch addresses spatial axes in reverse embedding order.
            let shape = sides.iter().rev().collect::<Vec<_>>();
            for i in 0..shape.len() {
                let same = (i..shape.len())
                    .filter(|&j| shape[j] == shape[i])
                    .collect::<Vec<_>>();
                order.swap(i, same[rng.index(same.len())]);
            }
            flips = (0..shape.len()).filter(|_| rng.index(2) == 1).collect();
        }

        let mut offsets = Vec::new();
        if options.translation {
            let mut rng = stream(b"grid-translation-v1", self.seed, step);
            offsets.reserve(rows.len());
            for pick in rows.iter().filter(|p| p.starts_decision()) {
                let StaticInputs::Grid(input) = &pick.game.topology else {
                    return Err("Grid augmentation requires grid inputs.".into());
                };
                let shift = offset(&mut rng, sides, input.extent);
                offsets.extend(std::iter::repeat_n(shift, pick.decision().rows.len()));
            }
            debug_assert_eq!(offsets.len(), rows.len());
        }
        Ok(Some(GridTransform {
            order,
            flips,
            offsets,
        }))
    }
}

// Place the zero-based box first. Reflections and equal-length axis swaps
// bijectively map these placements to all placements of the oriented box.
fn offset(rng: &mut Sampler, sides: &[usize], extent: [usize; 3]) -> usize {
    let mut shift = 0;
    for (&side, width) in sides.iter().zip(extent).rev() {
        shift = shift * side + rng.index(side - width + 1);
    }
    shift
}

#[cfg(test)]
#[test]
fn transforms_follow_decisions_and_fit_the_padded_axes() {
    use super::runner::game_record::{Decision, GameRecord, Row};
    use crate::graph::{Graph, Vertex};
    use serde_json::json;
    use std::collections::BTreeSet;

    let mut data = serde_json::from_str::<serde_json::Value>(include_str!(
        "../../../../training/go-cnn-run.json"
    ))
    .unwrap();
    data["seed"] = json!(2301);
    data["grid"] = json!({"sideLens":[3, 4, 3]});
    data["training"]["gridAugmentation"] = json!({"translation":true});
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
    let game = GameRecord {
        topology: StaticInputs::new(&board, settings.grid.as_ref()).unwrap(),
        decisions: vec![Decision {
            rows: (0..2)
                .map(|prefix| Row {
                    features: Default::default(),
                    prefix,
                    policy: Box::default(),
                })
                .collect(),
            temporal: Box::default(),
            phase: 0,
        }],
        owner: vec![],
        terminal: Default::default(),
        score_scale: 1.,
    };
    // Even consecutive draws of the same decision may choose different placements.
    let batch: Vec<_> = (0..32).flat_map(|_| game.picks(0)).collect();
    let sample = |settings: &Settings| settings.grid_transform(7, &batch).unwrap().unwrap();
    let tr = sample(&settings);
    assert_eq!(tr.order, [0, 1, 2]);
    assert!(tr.flips.is_empty());
    assert_eq!(tr.offsets.len(), batch.len());
    assert!(tr.offsets.as_chunks::<2>().0.iter().all(|[a, b]| a == b));
    assert_eq!(
        tr.offsets.iter().copied().collect::<BTreeSet<_>>(),
        BTreeSet::from([0, 1, 12, 13])
    );

    settings.training.grid_augmentation.orientation = true;
    assert_eq!(sample(&settings).offsets, tr.offsets);
    settings.training.grid_augmentation.translation = false;
    for step in 0..16 {
        let tr = settings.grid_transform(step, &batch).unwrap().unwrap();
        assert!(tr.offsets.is_empty());
        assert_eq!(tr.order[1], 1);
    }
}
