use super::{registry::Registration, Forecast};
use crate::game::{Game, Position, Sampler};
use crate::moves::Choice;
use crate::Result;

/// Logits are sparse, in the same order as the supplied legal actions.
/// Only the adapter at the evaluator boundary applies the legal mask.
pub struct Evaluation {
    /// Game-specific outcome predictions in a fixed order across actors.
    pub forecast: Forecast,
    pub logits: Vec<f32>,
}

impl Evaluation {
    pub fn duel(lead: f32, logits: Vec<f32>) -> Self {
        let value = libm::tanhf(lead).clamp(-0.98, 0.98);
        Self {
            forecast: Forecast::pairs(super::pairwise::from_lead(value).into()),
            logits,
        }
    }

    pub fn uniform(seats: usize, actions: &[usize]) -> Self {
        Self {
            forecast: Forecast::uniform(seats),
            logits: vec![0.; actions.len()],
        }
    }

    pub fn normalize(&mut self, count: usize) -> Result<()> {
        if self.logits.len() != count || !self.logits.iter().all(|v| v.is_finite()) {
            return Err("Invalid policy from evaluator.".into());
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

/// A game can derive supervision and final counts in the same scoring pass.
/// The game owns the scale of point errors. Counts are for live diagnostics.
#[cfg(all(feature = "training", not(target_arch = "wasm32")))]
#[derive(Default)]
pub struct TerminalData {
    pub ownership: Option<Vec<usize>>,
    /// Multiplier applied to each point error before squaring. Zero omits the target.
    pub score_scale: f32,
    pub counts: Vec<(&'static str, Vec<usize>)>,
}

/// This interface depends on the rules. The rules never invoke search.
pub trait Evaluate: Game + Sized + 'static {
    type Utility: super::Utility<Self>;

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

    #[cfg(all(feature = "training", not(target_arch = "wasm32")))]
    fn terminal_data(&self, _p: &Position<Self::State>) -> TerminalData {
        TerminalData::default()
    }

    /// Actual occupants for future-position targets, in stable vertex order.
    /// Zero denotes empty. Territory and the current action prefix are excluded.
    #[cfg(all(feature = "training", not(target_arch = "wasm32")))]
    fn occupancy(_state: &Self::State) -> Option<&[u64]> {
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
