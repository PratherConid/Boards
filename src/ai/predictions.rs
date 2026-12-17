//! Raw predictions for one immutable model, before masking or exploration.
use super::tensors::{Input, Prediction};
use std::{
    collections::{HashMap, VecDeque},
    sync::Arc,
};

pub struct Cache {
    entries: HashMap<Arc<Input>, Arc<Prediction>>,
    order: VecDeque<Arc<Input>>,
    bytes: usize,
    limit: usize,
}

fn cost(input: &Input, value: &Prediction) -> usize {
    // Count shared topology each time for a conservative bound on payload.
    let graph = &input.topology;
    256 + 16 * graph.sources.len()
        + 8 * graph.degree.len()
        + 4 * (input.features.nodes.len()
            + input.features.context.len()
            + value.sites.len()
            + value.extras.len()
            + value.values.len())
}

impl Cache {
    pub fn new(limit: usize) -> Self {
        Self {
            entries: HashMap::new(),
            order: VecDeque::new(),
            bytes: 0,
            limit,
        }
    }

    pub fn get(&self, input: &Input) -> Option<Arc<Prediction>> {
        self.entries.get(input).cloned()
    }

    pub fn insert(&mut self, input: Arc<Input>, prediction: Arc<Prediction>) {
        let bytes = cost(&input, &prediction);
        if bytes > self.limit || self.entries.contains_key(&input) {
            return;
        }
        while self.bytes + bytes > self.limit {
            let old = self.order.pop_front().unwrap();
            let value = self.entries.remove(&old).unwrap();
            self.bytes -= cost(&old, &value);
        }
        self.bytes += bytes;
        self.order.push_back(Arc::clone(&input));
        self.entries.insert(input, prediction);
    }
}
