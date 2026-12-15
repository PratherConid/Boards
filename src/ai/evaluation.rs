use super::model::{Inference, Input, Model, ModelSpec, Prediction};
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
pub trait Evaluate: Game {
    const MODEL: Option<ModelSpec> = None;

    fn encode(&self, _position: &Position<Self::State>, _prefix: &[usize]) -> Result<Input> {
        Err("This game has no neural feature encoder.".into())
    }

    /// Decode raw outputs into the legal action order and stable seat order.
    fn decode_prediction(
        &self,
        _position: &Position<Self::State>,
        _actions: &[usize],
        _prediction: &Prediction,
    ) -> Result<Evaluation> {
        Err("This game has no neural feature decoder.".into())
    }

    /// An automatic player can need a fallback when a legal decision
    /// repeatedly fails to advance play. Analysis retains the full mask.
    fn recovery_move(&self, _p: &Position<Self::State>) -> Option<crate::moves::Choice> {
        None
    }

    /// Optional one-based stone color on each vertex, zero for neutral.
    fn ownership(&self, _position: &Position<Self::State>) -> Option<Vec<u64>> {
        None
    }

    fn heuristic(
        &self,
        position: &Position<Self::State>,
        prefix: &[usize],
        actions: &[usize],
    ) -> Evaluation;
}

#[derive(Default)]
pub enum Evaluator {
    #[default]
    Heuristic,
    Local(Box<Inference>),
    #[cfg(all(feature = "training", not(target_arch = "wasm32")))]
    Shared(super::batch::Client),
}

impl Evaluator {
    pub fn local(model: Model) -> Self {
        Self::Local(Box::new(Inference::new(model, 131072)))
    }

    pub fn predict<G: Evaluate>(
        &mut self,
        game: &G,
        position: &Position<G::State>,
        prefix: &[usize],
        actions: &[usize],
    ) -> Result<Evaluation> {
        let mut evaluation = match self {
            Self::Heuristic => game.heuristic(position, prefix, actions),
            neural => {
                let input = game.encode(position, prefix)?;
                let prediction = match neural {
                    Self::Local(inference) => inference.batch(vec![input]).pop().unwrap(),
                    #[cfg(all(feature = "training", not(target_arch = "wasm32")))]
                    Self::Shared(client) => client.predict(input)?,
                    _ => unreachable!(),
                };
                game.decode_prediction(position, actions, &prediction)?
            }
        };
        evaluation.normalize(game.info().seats.len(), actions.len())?;
        Ok(evaluation)
    }
}
