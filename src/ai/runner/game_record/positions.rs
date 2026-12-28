//! Attach future boards while the rules already have each position in hand.
//! A pass counts as a ply. Prefixes, repeated copies and search visits do not.
use super::{Choices, Row};
use crate::{ai::Evaluate, game::Position, Result};
use std::sync::Arc;

pub(super) struct Observation {
    pub event: usize,
    pub rows: Vec<Row>,
    pub future: Vec<Arc<[u64]>>,
    ply: usize,
}

pub(in crate::ai::runner) struct Observations {
    pub(super) moves: Vec<Observation>,
    pub choices: Choices,
    // Each horizon advances over the selected moves just once.
    next: Vec<(usize, usize)>,
}

impl Observations {
    pub fn new(offsets: &[usize]) -> Self {
        Self {
            moves: vec![],
            choices: Choices::default(),
            next: offsets.iter().map(|&offset| (offset, 0)).collect(),
        }
    }

    pub fn push(&mut self, event: usize, ply: usize, rows: Vec<Row>) {
        self.moves.push(Observation {
            event,
            rows,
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
            while let Some(sample) = self.moves.get_mut(*next) {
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
