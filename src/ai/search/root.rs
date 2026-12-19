//! A search can specialize the root and observe each backed-up result.
//! Both hooks live for one visit budget. Promoting a subtree retains neither.
use crate::ai::{policy::Policy, tree::Node, Budget};
use crate::game::Sampler;

pub trait RootPolicy {
    fn select(&self, nodes: &[Node], rng: &mut Sampler, policy: &Policy) -> usize {
        nodes[0].select(nodes, rng, policy)
    }

    fn observe(&mut self, _slot: usize, _values: &[f32]) {}
}

pub struct Standard;
impl RootPolicy for Standard {}

pub struct Rollouts<'a, R = Standard> {
    pub budget: Budget,
    pub rng: &'a mut Sampler,
    pub root: R,
}

impl<'a> Rollouts<'a> {
    pub fn new(budget: Budget, rng: &'a mut Sampler) -> Self {
        Self {
            budget,
            rng,
            root: Standard,
        }
    }
}
