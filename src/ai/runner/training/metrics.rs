//! Report validation means for the selected action rows.
use super::{batches::Selection, data::window::Window, runner::learner::Learner, Result};
use serde_json::{json, Value};
use std::collections::BTreeMap;

#[derive(Default)]
struct Scores {
    rows: usize,
    sums: BTreeMap<String, f64>,
}

impl Scores {
    fn report(self) -> Value {
        let mut output = json!({"rows":self.rows});
        for (key, sum) in self.sums {
            output[key] = json!(sum / self.rows as f64);
        }
        output
    }
}

pub fn validation(learner: &mut Learner, window: &Window, batch_size: usize) -> Result<Value> {
    let mut totals = BTreeMap::<String, Scores>::new();
    window.visit(Selection::Validation, batch_size, |batch| {
        let losses = learner.evaluate(batch)?;
        for (i, pick) in batch.iter().enumerate() {
            let row = pick.row;
            let phase = ["early", "middle", "late"][row.phase];
            for name in [
                "overall".into(),
                format!("vertices.{}", pick.game.topology.vertices()),
                format!("prefix.{}", row.prefix),
                format!("phase.{phase}"),
            ] {
                let total = totals.entry(name).or_default();
                total.rows += 1;
                for (key, values) in &losses {
                    *total.sums.entry(key.clone()).or_default() += values[i];
                }
            }
        }
        Ok(())
    })?;
    Ok(json!(totals
        .into_iter()
        .map(|(name, m)| (name, m.report()))
        .collect::<BTreeMap<_, _>>()))
}
