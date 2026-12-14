use super::*;
use crate::graph::MAX_VERTICES;
pub fn check_size(n: usize) -> Result<usize> {
    if n > MAX_VERTICES {
        Err("A Cleg board can have at most 16,384 vertices.".into())
    } else {
        Ok(n)
    }
}
pub fn checked_product(dims: &[usize]) -> Result<usize> {
    if dims.is_empty() || dims.contains(&0) {
        return Err("Cleg lattice dimensions must be positive integers.".into());
    }
    Ok(dims.iter().copied().fold(1usize, usize::saturating_mul))
}
pub fn source_limit(s: &str) -> Result<()> {
    if s.encode_utf16().count() > 131072 {
        return Err("A Cleg program can contain at most 131,072 characters.".into());
    }
    Ok(())
}
pub const MAX_WORK: usize = 2_000_000;
pub struct Context {
    seed: Option<u32>,
    steps: usize,
}
impl Context {
    pub fn new(seed: Option<u32>) -> Self {
        Self {
            seed,
            steps: MAX_WORK,
        }
    }
    pub fn spend(&mut self, n: usize) -> Result<()> {
        self.steps = self
            .steps
            .checked_sub(n)
            .ok_or("Cleg exceeded its evaluation budget.")?;
        Ok(())
    }
    /// Charge actual sparse storage. Large boxes can be scanned and filtered
    /// before the vertex limit is applied to the surviving lattice.
    pub fn account(&mut self, board: &Board) -> Result<()> {
        let coords = board.len().saturating_mul(board.dim());
        let arcs = board.adj.iter().map(|row| row.len()).sum::<usize>();
        self.spend(coords.saturating_add(arcs))
    }
    pub fn lattice(&mut self, dims: &[usize]) -> Result<usize> {
        let n = checked_product(dims)?;
        self.spend(n.saturating_mul(dims.len()))?;
        Ok(n)
    }
    /// Mulberry32 with the same overflow semantics and draw order as Goes.
    pub fn random(&mut self) -> Result<f64> {
        let state = self
            .seed
            .as_mut()
            .ok_or("This Goes game needs its original boardSeed to reproduce its Cleg board.")?;
        *state = state.wrapping_add(0x6d2b79f5);
        let mut t = (*state ^ (*state >> 15)).wrapping_mul(*state | 1);
        t = t.wrapping_add((t ^ (t >> 7)).wrapping_mul(t | 61)) ^ t;
        Ok((t ^ (t >> 14)) as f64 / 4294967296.)
    }
    pub fn sample<T: Ord>(
        &mut self,
        mut items: Vec<T>,
        fraction: bool,
        amount: f64,
        take: bool,
    ) -> Result<Vec<T>> {
        if !amount.is_finite() || amount < 0. || !fraction && amount.fract() != 0. {
            return Err("Invalid random selection count or fraction.".into());
        }
        items.sort();
        let n = items.len();
        let count = (if fraction { amount * n as f64 } else { amount } as usize).min(n);
        for i in 0..count {
            let j = i + (self.random()? * (n - i) as f64) as usize;
            items.swap(i, j)
        }
        if take {
            items.truncate(count)
        } else {
            items.drain(..count);
        }
        Ok(items)
    }
}
