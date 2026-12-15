//! The same opening is used on tiled boards and arbitrary embedded graphs.
use super::{seat, Graph, Result, Sampler, BACK_RANK, PAWN};

pub(super) struct Formation {
    pub cells: Vec<i8>,
    pub ranks: BackRanks,
}

pub(in crate::chess) struct BackRanks([[usize; BACK_RANK.len()]; 2]);

impl Formation {
    pub fn new(graph: &Graph) -> Result<Self> {
        let ranks = BackRanks(super::ranks::back_ranks(graph)?);
        let mut cells = vec![0; graph.len()];
        let mut touches = vec![[false; 2]; graph.len()];
        for side in [1, -1] {
            for (&id, piece) in ranks.0[seat(side)].iter().zip(BACK_RANK) {
                cells[id] = side * piece;
                for neighbor in graph.adjacent(id) {
                    touches[neighbor][seat(side)] = true;
                }
            }
        }
        // Only the original pieces contribute neighbors. Pawns never spread.
        for (cell, adjacent) in cells.iter_mut().zip(touches) {
            if *cell == 0 {
                *cell = match adjacent {
                    [true, false] => PAWN,
                    [false, true] => -PAWN,
                    _ => 0,
                };
            }
        }
        Ok(Self { cells, ranks })
    }
}

impl BackRanks {
    // Each array is in ascending board order. Use one permutation for both.
    pub fn shuffle(&self, cells: &mut [i8], rng: &mut Sampler) {
        let mut order = BACK_RANK;
        rng.shuffle(&mut order);
        for side in [1, -1] {
            for (&site, piece) in self.0[seat(side)].iter().zip(order) {
                cells[site] = side * piece;
            }
        }
    }
}
