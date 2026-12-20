//! A batch pins only the games that own its rows. Complete decisions stay
//! together for optimization. Measurement and export can visit individual rows.
use super::{
    data::{
        features::{Cache, Encoded, Row},
        window::Window,
        Partition,
    },
    runner::python::{Orientation, Sample},
    sampling::Draws,
    Result,
};
use crate::{ai::grid::GridSpec, game::Sampler};
use sha2::{Digest, Sha256};
use std::{collections::BTreeMap, rc::Rc};

pub struct Example {
    pub family: Rc<str>,
    game: Rc<Encoded>,
    position: usize,
}

impl Example {
    pub fn row(&self) -> &Row {
        &self.game.rows[self.position]
    }
    fn sample(&self) -> Sample<'_> {
        self.game.sample(self.position)
    }
}

#[derive(Default)]
pub struct Batch(pub Vec<Example>);

impl Batch {
    pub fn samples(&self) -> Vec<Sample<'_>> {
        self.0.iter().map(Example::sample).collect()
    }

    pub fn groups(&self) -> BTreeMap<&str, Vec<usize>> {
        let mut groups = BTreeMap::<&str, Vec<usize>>::new();
        for (i, row) in self.0.iter().enumerate() {
            groups.entry(&row.family).or_default().push(i);
        }
        groups
    }

    pub fn draw(draws: &mut Draws, cache: &mut Cache, count: usize) -> Result<Option<Self>> {
        let mut rows = vec![];
        let mut decisions = 0;
        for _ in 0..count {
            let Some(draw) = draws.next() else {
                break;
            };
            let game = cache.get(&draw.loc)?;
            let start = game.offsets[draw.index];
            let end = game.offsets[draw.index + 1];
            let family: Rc<str> = Rc::from(draw.loc.family.as_str());
            if !draws.accept(draw, end - start) {
                break;
            }
            decisions += 1;
            rows.extend((start..end).map(|position| Example {
                game: game.clone(),
                family: family.clone(),
                position,
            }));
        }
        if rows.is_empty() {
            return Ok(None);
        }
        draws.batch(decisions, rows.len());
        Ok(Some(Self(rows)))
    }
}

#[derive(Clone, Copy)]
pub enum Selection {
    Calibration,
    Validation,
    Export,
}

pub fn visit(
    window: &Window,
    cache: &mut Cache,
    selection: Selection,
    limit: usize,
    mut visit: impl FnMut(&Batch) -> Result<()>,
) -> Result<()> {
    let partition = match selection {
        Selection::Calibration => Partition::Train,
        Selection::Export
            if !window
                .games
                .iter()
                .any(|g| g.partition == Some(Partition::Valid)) =>
        {
            Partition::Train
        }
        _ => Partition::Valid,
    };
    let mut batch = Batch::default();
    for item in window
        .games
        .iter()
        .filter(|g| g.partition == Some(partition))
    {
        let game = cache.get(&item.loc)?;
        let family: Rc<str> = Rc::from(item.loc.family.as_str());
        let end = if matches!(selection, Selection::Calibration) {
            1
        } else {
            game.rows.len()
        };
        for position in 0..end {
            batch.0.push(Example {
                game: game.clone(),
                family: family.clone(),
                position,
            });
            if batch.0.len() == limit {
                visit(&batch)?;
                if matches!(selection, Selection::Export) {
                    return Ok(());
                }
                batch.0.clear();
            }
        }
    }
    if !batch.0.is_empty() {
        visit(&batch)?;
    }
    Ok(())
}

/// Independently shuffle axes of equal size and reflect any subset. PyTorch
/// addresses spatial axes in reverse order relative to the saved embedding.
pub fn orientation(grid: &GridSpec, seed: u64, step: usize) -> Orientation {
    let digest = Sha256::new()
        .chain_update(b"grid-orientation-v1")
        .chain_update(seed.to_le_bytes())
        .chain_update((step as u64).to_le_bytes())
        .finalize();
    let mut rng = Sampler(u64::from_le_bytes(digest[..8].try_into().unwrap()));
    let sides = grid.side_lens.iter().rev().collect::<Vec<_>>();
    let mut order = (0..sides.len()).collect::<Vec<_>>();
    for i in 0..sides.len() {
        let same = (i..sides.len())
            .filter(|&j| sides[j] == sides[i])
            .collect::<Vec<_>>();
        order.swap(i, same[rng.index(same.len())]);
    }
    let flips = (0..sides.len()).filter(|_| rng.index(2) == 1).collect();
    Orientation { order, flips }
}
