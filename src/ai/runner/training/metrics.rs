//! Neural measurements are per row. Only the native trainer knows how
//! examples are grouped or which rows form a validation population.
use super::{
    batches::Selection,
    data::window::Window,
    runner::python::{Learner, Weights},
    Result,
};
use serde_json::{json, Value};
use std::collections::BTreeMap;

#[derive(Default)]
struct Scores {
    rows: usize,
    weight: f64,
    sums: BTreeMap<String, f64>,
}

impl Scores {
    fn report(self) -> Value {
        let mut output = json!({"rows":self.rows,"weight":self.weight});
        for (key, sum) in self.sums {
            output[key] = json!(sum / self.weight);
        }
        output
    }
}

pub fn validation(
    learner: &mut Learner,
    weights: Weights,
    window: &mut Window,
    batch_size: usize,
) -> Result<Value> {
    let mut totals = BTreeMap::<String, Scores>::new();
    window.visit(Selection::Validation, batch_size, |batch| {
        let losses = learner.evaluate(weights, batch)?;
        for (i, pick) in batch.iter().enumerate() {
            let row = pick.row();
            let weight = f64::from(pick.decision().weight());
            let phase = ["early", "middle", "late"][pick.decision().phase];
            for name in [
                "overall".into(),
                format!("family.{}", pick.family),
                format!("vertices.{}", pick.game.topology.vertices()),
                format!("prefix.{}", row.prefix),
                format!("phase.{phase}"),
            ] {
                let total = totals.entry(name).or_default();
                total.rows += 1;
                total.weight += weight;
                for (key, values) in &losses {
                    *total.sums.entry(key.clone()).or_default() += values[i] * weight;
                }
                *total.sums.entry("uniformPolicy".into()).or_default() +=
                    (row.policy.len() as f64).ln() * weight;
            }
        }
        Ok(())
    })?;
    Ok(json!(totals
        .into_iter()
        .map(|(name, m)| (name, m.report()))
        .collect::<BTreeMap<_, _>>()))
}
