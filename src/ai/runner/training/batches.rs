//! Batch selection pins the game records. Optimization takes whole decisions,
//! while measurement and export may visit a subset of their rows.
use super::{
    data::{window::Window, Partition},
    runner::{game_record::Pick, python::Orientation},
    sampling::Draws,
    Result,
};
use crate::{ai::grid::GridSpec, game::Sampler};
use sha2::{Digest, Sha256};
use std::{collections::BTreeMap, rc::Rc};

pub fn groups(picks: &[Pick]) -> BTreeMap<&str, Vec<usize>> {
    let mut groups = BTreeMap::<&str, Vec<usize>>::new();
    for (i, pick) in picks.iter().enumerate() {
        groups.entry(&pick.family).or_default().push(i);
    }
    groups
}

#[derive(Clone, Copy)]
pub enum Selection {
    Calibration,
    Validation,
    Export,
}

impl Window<'_, '_> {
    pub fn draw(&mut self, draws: &mut Draws, count: usize) -> Result<Vec<Pick>> {
        let mut picks = vec![];
        let mut decisions = 0;
        for _ in 0..count {
            let Some(draw) = draws.next(self) else {
                break;
            };
            let game = self.records.get(&draw.loc)?;
            let family = Rc::from(draw.loc.family.as_str());
            let rows = game.picks(&family, draw.index);
            if !draws.accept(draw, rows.len()) {
                break;
            }
            decisions += 1;
            picks.extend(rows);
        }
        if !picks.is_empty() {
            draws.batch(decisions, picks.len());
        }
        Ok(picks)
    }

    pub fn visit(
        &mut self,
        selection: Selection,
        limit: usize,
        mut visit: impl FnMut(&[Pick]) -> Result<()>,
    ) -> Result<()> {
        let partition = match selection {
            Selection::Calibration => Partition::Train,
            Selection::Export
                if !self
                    .games
                    .iter()
                    .any(|g| g.partition == Some(Partition::Valid)) =>
            {
                Partition::Train
            }
            _ => Partition::Valid,
        };
        let mut batch = vec![];
        for item in self.games.iter().filter(|g| g.partition == Some(partition)) {
            let game = self.records.get(&item.loc)?;
            let family = Rc::from(item.loc.family.as_str());
            let rows = (0..game.decisions.len()).flat_map(|i| game.picks(&family, i));
            for pick in rows {
                batch.push(pick);
                if batch.len() == limit {
                    visit(&batch)?;
                    if matches!(selection, Selection::Export) {
                        return Ok(());
                    }
                    batch.clear();
                }
                if matches!(selection, Selection::Calibration) {
                    break;
                }
            }
        }
        if !batch.is_empty() {
            visit(&batch)?;
        }
        Ok(())
    }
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
