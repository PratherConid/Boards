//! A search can specialize the root and observe each backed-up result.
//! Both hooks live for one visit budget.
use crate::ai::{
    tree::{Branch, Edge, Node},
    Budget, Puct,
};
use crate::game::Sampler;

pub trait RootPolicy {
    fn select(&self, nodes: &[Node], rng: &mut Sampler, puct: &Puct) -> usize {
        nodes[0].select(nodes, rng, puct, true)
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

impl Node {
    /// Only a terminal child can establish a win. A sampled chance
    /// outcome or a promising continuation is no proof.
    pub(in crate::ai) fn wins(&self, edge: &Edge, nodes: &[Node]) -> bool {
        let Branch::Decision { actor, .. } = self.branch else {
            unreachable!()
        };
        edge.child.is_some_and(|i| {
            matches!(nodes[i].branch,
            Branch::Terminal { winner: Some(w) } if w == actor)
        })
    }

    fn compare(&self, a: &Edge, b: &Edge, nodes: &[Node]) -> std::cmp::Ordering {
        let Branch::Decision { actor, .. } = self.branch else {
            unreachable!()
        };
        let stats = |e: &Edge| e.child.map(|i| &nodes[i]);
        self.wins(b, nodes)
            .cmp(&self.wins(a, nodes))
            .then_with(|| match (stats(a), stats(b)) {
                (Some(x), Some(y)) => y.visits.cmp(&x.visits).then_with(|| {
                    y.estimate.utilities[actor].total_cmp(&x.estimate.utilities[actor])
                }),
                (Some(_), None) => std::cmp::Ordering::Less,
                (None, Some(_)) => std::cmp::Ordering::Greater,
                (None, None) => b.prior.total_cmp(&a.prior),
            })
    }

    pub(in crate::ai) fn best(&self, nodes: &[Node]) -> &Edge {
        self.edges
            .iter()
            .min_by(|a, b| self.compare(a, b, nodes))
            .unwrap()
    }

    pub(in crate::ai) fn ranked(&self, nodes: &[Node]) -> Vec<&Edge> {
        let mut edges: Vec<_> = self.edges.iter().collect();
        edges.sort_by(|a, b| self.compare(a, b, nodes));
        edges
    }
}

impl super::Tree {
    pub fn select(&self, temperature: f64, rng: &mut Sampler) -> crate::Result<usize> {
        let root = &self.nodes[0];
        let best = root.best(&self.nodes);
        if temperature == 0. || root.wins(best, &self.nodes) {
            return Ok(best.action);
        }
        let weights = root
            .edges
            .iter()
            .map(|e| e.child.map_or(0., |id| f64::from(self.nodes[id].visits)))
            .collect::<Vec<_>>();
        Ok(root.edges[draw(&weights, temperature, rng)?].action)
    }
}

pub(in crate::ai) fn draw(
    weights: &[f64],
    temperature: f64,
    rng: &mut Sampler,
) -> crate::Result<usize> {
    let largest = weights.iter().copied().fold(0., f64::max);
    if largest <= 0. {
        return Err("No action with positive weight.".into());
    }
    let scaled = |&w: &f64| {
        if temperature <= 1e-4 {
            f64::from(w == largest)
        } else {
            libm::pow(w / largest, 1. / temperature)
        }
    };
    let mut r = rng.fraction() * weights.iter().map(scaled).sum::<f64>();
    let mut last = 0;
    for (i, w) in weights.iter().map(scaled).enumerate() {
        if w > 0. {
            last = i;
            r -= w;
            if r < 0. {
                break;
            }
        }
    }
    Ok(last)
}
