use super::registry::Registration;
use crate::game::{Game, Outcome, Position, Sampler};
use crate::moves::Choice;
use crate::Result;

/// Values have stable seat order. In a multiplayer tie, tied leaders get
/// zero, other seats lose. A sole winner gets one. A draw is all zeroes.
pub fn utilities(result: &Outcome, seats: usize) -> Vec<f32> {
    let mut values = vec![if result.winners.is_empty() { 0. } else { -1. }; seats];
    for winner in &result.winners {
        values[winner.index()] = if result.winners.len() == 1 { 1. } else { 0. };
    }
    values
}

/// Logits are sparse, in the same order as the supplied legal actions.
/// Only the adapter at the evaluator boundary applies the legal mask.
pub struct Evaluation {
    pub values: Vec<f32>,
    pub logits: Vec<f32>,
}

impl Evaluation {
    pub fn duel(lead: f32, logits: Vec<f32>) -> Self {
        let value = libm::tanhf(lead).clamp(-0.98, 0.98);
        Self {
            values: vec![value, -value],
            logits,
        }
    }

    pub fn uniform(values: Vec<f32>, actions: &[usize]) -> Self {
        Self {
            values,
            logits: vec![0.; actions.len()],
        }
    }

    pub fn normalize(&mut self, seats: usize, count: usize) -> Result<()> {
        if self.values.len() != seats
            || self.logits.len() != count
            || !self.values.iter().all(|v| (-1.0..=1.0).contains(v))
            || !self.logits.iter().all(|v| v.is_finite())
        {
            return Err("Invalid policy or seat values from evaluator.".into());
        }
        let max = self
            .logits
            .iter()
            .copied()
            .fold(f32::NEG_INFINITY, f32::max);
        let mut sum = 0.;
        // Small platform differences in exp/tanh can break a PUCT tie and
        // change every subsequent simulation. Use the same libm on both hosts.
        for p in &mut self.logits {
            *p = libm::expf(*p - max);
            sum += *p;
        }
        for p in &mut self.logits {
            *p /= sum;
        }
        Ok(())
    }
}

type Pick<G> = fn(&G, &Position<<G as Game>::State>, &[usize], &mut Sampler) -> Result<Choice>;

/// Sampling algorithms choose a complete move without an evaluator or a tree.
pub struct MoveSampler<G: Game> {
    pub id: &'static str,
    pub pick: Pick<G>,
}

impl<G: Game> MoveSampler<G> {
    pub const RANDOM: Self = Self {
        id: "random",
        pick: G::random_move,
    };
}

/// This interface depends on the rules. The rules never invoke search.
pub trait Evaluate: Game + Sized + 'static {
    /// The first registration is the fallback and must work without a file.
    /// Games can condition the list on their actual board and rules.
    fn evaluators(&self) -> Vec<Registration<Self>>;

    fn samplers(&self) -> &'static [MoveSampler<Self>] {
        &[MoveSampler::RANDOM]
    }

    /// An automatic player can need a fallback when a legal decision
    /// repeatedly fails to advance play. Analysis retains the full mask.
    fn recovery_move(&self, _p: &Position<Self::State>) -> Option<Choice> {
        None
    }

    /// Training coverage compares actual openings, independent of the learner.
    /// The runner additionally includes the board adjacency and played path.
    #[cfg(all(feature = "training", not(target_arch = "wasm32")))]
    fn opening_rules(&self, resolved: &serde_json::Value) -> serde_json::Value {
        resolved.clone()
    }

    #[cfg(all(feature = "training", not(target_arch = "wasm32")))]
    fn terminal_labels(&self, _p: &Position<Self::State>) -> Option<Vec<usize>> {
        None
    }

    /// Optional one-based stone color on each vertex, zero for neutral.
    fn ownership(&self, _position: &Position<Self::State>) -> Option<Vec<u64>> {
        None
    }
}

/// All evaluator implementations work on a typed game, including intermediate
/// selections. The search normalizes their output exactly once.
pub trait Evaluator<G: Game> {
    fn evaluate(
        &mut self,
        game: &G,
        position: &Position<G::State>,
        prefix: &[usize],
        actions: &[usize],
    ) -> Result<Evaluation>;
}

/// A pure scoring function can be registered directly. A stateful evaluator
/// can instead implement the trait and initialize its data in the factory.
impl<G: Game, F> Evaluator<G> for F
where
    F: FnMut(&G, &Position<G::State>, &[usize], &[usize]) -> Evaluation,
{
    fn evaluate(
        &mut self,
        game: &G,
        position: &Position<G::State>,
        prefix: &[usize],
        actions: &[usize],
    ) -> Result<Evaluation> {
        Ok(self(game, position, prefix, actions))
    }
}
