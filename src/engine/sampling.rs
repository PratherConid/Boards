//! A fresh host-supplied seed drives one decision. Only the chosen move enters the record.
use crate::{game::Game, game::Position, moves::Choice, Result};

pub struct Sampler(pub u64);

impl Sampler {
    // SplitMix64
    fn word(&mut self) -> u64 {
        self.0 = self.0.wrapping_add(0x9e3779b97f4a7c15);
        let mut word = self.0;
        word = (word ^ (word >> 30)).wrapping_mul(0xbf58476d1ce4e5b9);
        word = (word ^ (word >> 27)).wrapping_mul(0x94d049bb133111eb);
        word ^ (word >> 31)
    }

    /// A uniform fraction in [0, 1) for weighted sampling.
    pub fn fraction(&mut self) -> f64 {
        (self.word() >> 11) as f64 / (1_u64 << 53) as f64
    }

    // Use rejection to give every index the same number of accepted words.
    pub fn index(&mut self, count: usize) -> usize {
        self.index_u64(count as u64) as usize
    }

    // A set of move sequences can outgrow a 32-bit WebAssembly index.
    pub fn index_u64(&mut self, n: u64) -> u64 {
        let threshold = n.wrapping_neg() % n;
        loop {
            let word = self.word();
            if word >= threshold {
                return word % n;
            }
        }
    }

    pub fn shuffle<T>(&mut self, items: &mut [T]) {
        for i in (1..items.len()).rev() {
            items.swap(i, self.index(i + 1));
        }
    }

    /// Reservoir sampling avoids storing every completed route.
    pub fn choose<T>(&mut self, moves: impl Iterator<Item = T>) -> Result<T> {
        let mut chosen = None;
        for (i, item) in moves.enumerate() {
            if self.index(i + 1) == 0 {
                chosen = Some(item);
            }
        }
        chosen.ok_or_else(|| "No legal move is available.".into())
    }

    /// For drafts where all next selections have the same number of completions.
    pub fn complete<G: Game + ?Sized>(
        &mut self,
        game: &G,
        p: &Position<G::State>,
        mut prefix: Vec<usize>,
    ) -> Result<Choice> {
        loop {
            let draft = game.draft(p, &prefix);
            if draft.next.is_empty() {
                return draft
                    .complete
                    .ok_or_else(|| "No legal move is available.".into());
            }
            prefix.push(draft.next[self.index(draft.next.len())]);
        }
    }
}
