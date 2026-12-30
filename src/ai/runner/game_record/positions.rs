//! Attach targets while replay has each position in hand. Future boards
//! advance by ply. Search policies advance by non-forced choice.
use super::Policies;
use crate::{
    ai::{Evaluate, Features},
    game::Position,
    Result,
};
use std::sync::Arc;

pub(super) struct Observation {
    pub index: usize,
    pub prefix: usize,
    pub features: Features,
    pub future: Vec<Arc<[u64]>>,
    ply: usize,
}

pub(in crate::ai::runner) struct Observations {
    pub(super) samples: Vec<Observation>,
    pub policies: Policies,
    last_sample: Option<usize>,
    // Each horizon advances over the selected roots just once.
    next: Vec<(usize, usize)>,
}

impl Observations {
    pub fn new(offsets: &[usize]) -> Self {
        Self {
            samples: vec![],
            policies: Policies::default(),
            last_sample: None,
            next: offsets.iter().map(|&offset| (offset, 0)).collect(),
        }
    }

    /// Each sampled prefix opens a window starting at the current choice.
    /// Overlapping windows share the same targets, including zero-copy searches.
    pub fn choice(
        &mut self,
        legal: Vec<usize>,
        policy: &[f32],
        sampled: bool,
        horizon: usize,
    ) -> usize {
        let index = self.policies.len();
        if sampled {
            self.last_sample = Some(index);
        }
        let needed = self
            .last_sample
            .is_some_and(|start| index - start <= horizon);
        self.policies.0.push(if needed {
            legal.into_iter().zip(policy.iter().copied()).collect()
        } else {
            Box::default()
        });
        index
    }

    pub fn push(&mut self, index: usize, ply: usize, prefix: usize, features: Features) {
        self.samples.push(Observation {
            index,
            prefix,
            features,
            future: Vec::with_capacity(self.next.len()),
            ply,
        });
    }

    pub fn observe<G: Evaluate>(&mut self, p: &Position<G::State>, vertices: usize) -> Result<()> {
        if self.next.is_empty() {
            return Ok(());
        }
        let cells = G::occupancy(&p.state).ok_or("Missing future occupancy.")?;
        if cells.len() != vertices {
            return Err("Occupancy size disagrees with the board.".into());
        }
        let mut board = None;
        for (offset, next) in &mut self.next {
            while let Some(sample) = self.samples.get_mut(*next) {
                if p.result.is_none() && p.ply - sample.ply < *offset {
                    break;
                }
                // Clamp remaining horizons at game end and share that snapshot across
                // all remaining decisions. Unrequested boards are never copied.
                let snapshot = board.get_or_insert_with(|| Arc::from(cells));
                sample.future.push(Arc::clone(snapshot));
                *next += 1;
            }
        }
        Ok(())
    }
}
