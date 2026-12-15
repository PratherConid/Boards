use super::registry::Registration;
use crate::game::{Game, Outcome, Position};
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

/// This interface depends on the rules. The rules never invoke search.
pub trait Evaluate: Game + Sized + 'static {
    /// The first registration is the fallback and must work without a file.
    /// Games can condition the list on their actual board and rules.
    fn evaluators(&self) -> Vec<Registration<Self>>;

    /// An automatic player can need a fallback when a legal decision
    /// repeatedly fails to advance play. Analysis retains the full mask.
    fn recovery_move(&self, _p: &Position<Self::State>) -> Option<crate::moves::Choice> {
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

    fn adaptive_exploration(&self) -> bool {
        false
    }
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

impl<G: Game> dyn Evaluator<G> + '_ {
    pub fn predict(
        &mut self,
        game: &G,
        position: &Position<G::State>,
        prefix: &[usize],
        actions: &[usize],
    ) -> Result<Evaluation> {
        let mut output = self.evaluate(game, position, prefix, actions)?;
        output.normalize(game.info().seats.len(), actions.len())?;
        Ok(output)
    }
}
