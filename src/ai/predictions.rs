//! Raw predictions for one immutable model, before masking or exploration.
use super::tensors::{Input, Prediction};
use std::{
    collections::{HashMap, VecDeque},
    sync::Arc,
};

pub struct Cache {
    entries: HashMap<Arc<Input>, Arc<Prediction>>,
    order: VecDeque<Arc<Input>>,
    topology_refs: HashMap<usize, usize>,
    bytes: usize,
    limit: usize,
}

fn entry_bytes(input: &Input, value: &Prediction) -> usize {
    256 + 4
        * (input.features.nodes.len()
            + input.features.context.len()
            + value.sites.len()
            + value.extras.len()
            + value.pairwise_ahead.as_ref().map_or(0, Vec::len)
            + value.score_margin_distribution.as_ref().map_or(0, Vec::len)
            + value.scores.as_ref().map_or(0, Vec::len))
}

// Each retained input keeps its allocation alive. Count each allocation once,
// even when two separate bindings happen to have equal topology contents.
fn allocation(input: &Input) -> usize {
    Arc::as_ptr(&input.topology).addr()
}

impl Cache {
    pub fn new(limit: usize) -> Self {
        Self {
            entries: HashMap::new(),
            order: VecDeque::new(),
            topology_refs: HashMap::new(),
            bytes: 0,
            limit,
        }
    }

    pub fn get(&self, input: &Input) -> Option<Arc<Prediction>> {
        self.entries.get(input).cloned()
    }

    pub fn insert(&mut self, input: Arc<Input>, prediction: Arc<Prediction>) {
        let bytes = entry_bytes(&input, &prediction);
        if bytes + input.topology.bytes() > self.limit || self.entries.contains_key(&input) {
            return;
        }
        let refs = self.topology_refs.entry(allocation(&input)).or_default();
        if *refs == 0 {
            self.bytes += input.topology.bytes();
        }
        *refs += 1;
        while self.bytes + bytes > self.limit {
            let old = self.order.pop_front().unwrap();
            let value = self.entries.remove(&old).unwrap();
            self.bytes -= entry_bytes(&old, &value);
            let key = allocation(&old);
            let refs = self.topology_refs.get_mut(&key).unwrap();
            *refs -= 1;
            if *refs == 0 {
                self.topology_refs.remove(&key);
                self.bytes -= old.topology.bytes();
            }
        }
        self.bytes += bytes;
        self.order.push_back(Arc::clone(&input));
        self.entries.insert(input, prediction);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::ai::{
        grid::GridInput,
        tensors::{Features, StaticInputs, Topology},
    };

    #[test]
    fn shared_arrays_are_charged_once_and_hash_matches_still_check_geometry() {
        let grid = |pixel| {
            Topology::prepare(StaticInputs::Grid(GridInput {
                slots: vec![0],
                geometry: vec![1., pixel],
                cells: 1,
                extent: [1; 3],
            }))
        };
        let input = |topology, x| {
            Arc::new(Input {
                topology,
                features: Features {
                    nodes: vec![x],
                    context: vec![],
                },
            })
        };
        let answer = Arc::new(Prediction {
            sites: vec![0.],
            extras: vec![],
            pairwise_ahead: Some(vec![0., 1., 0.]),
            score_margin_distribution: None,
            scores: None,
        });
        let a = input(grid(0.), 1.);
        let b = input(Arc::clone(&a.topology), 2.);
        let mut cache = Cache::new(a.topology.bytes() + 2 * entry_bytes(&a, &answer));
        cache.insert(Arc::clone(&a), Arc::clone(&answer));
        cache.insert(Arc::clone(&b), Arc::clone(&answer));
        assert_eq!(cache.bytes, cache.limit);
        assert!(cache.get(&input(grid(0.), 1.)).is_some());
        // Grid hashes depend on the slots. Equal slots can carry different edges.
        let c = input(grid(1.), 1.);
        assert!(cache.get(&c).is_none());
        cache.insert(Arc::clone(&c), answer);
        assert!(cache.get(&a).is_none() && cache.get(&b).is_none());
        assert!(cache.get(&c).is_some());
        assert_eq!(cache.topology_refs.len(), 1);
    }
}
