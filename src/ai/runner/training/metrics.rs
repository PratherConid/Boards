//! Neural measurements are per row. Only the native trainer knows how
//! examples are grouped or which rows form a validation population.
use super::{
    batches::{self, Selection},
    data::{features::Cache, window::Window},
    runner::python::{Learner, Weights},
    Result,
};
use serde_json::{json, Value};
use std::collections::BTreeMap;

#[derive(Default)]
struct Calibration {
    games: usize,
    values: Vec<f64>,
    targets: Vec<f64>,
    error: f64,
    saturated: usize,
    entropy: f64,
}

impl Calibration {
    fn add(&mut self, values: &[f64], targets: &[f32], entropy: f64) {
        self.games += 1;
        self.entropy += entropy;
        self.values.resize(values.len(), 0.);
        self.targets.resize(values.len(), 0.);
        for (i, (&v, &target)) in values.iter().zip(targets).enumerate() {
            let t = f64::from(target);
            self.values[i] += v;
            self.targets[i] += t;
            self.error += (v - t).powi(2);
            self.saturated += usize::from(v.abs() > 0.95);
        }
    }

    fn report(self) -> Value {
        let games = self.games as f64;
        let n = games * self.values.len() as f64;
        let mean = |values: Vec<f64>| values.into_iter().map(|v| v / games).collect::<Vec<_>>();
        json!({"games":self.games,"meanValue":mean(self.values),"meanTarget":mean(self.targets),
            "meanSquaredError":self.error/n,"saturatedFraction":self.saturated as f64/n,
            "normalizedPolicyEntropy":self.entropy/games})
    }
}

pub fn calibration(
    learner: &mut Learner,
    window: &Window,
    cache: &mut Cache,
    batch_size: usize,
) -> Result<Value> {
    let mut by_size = BTreeMap::<usize, Calibration>::new();
    batches::visit(window, cache, Selection::Calibration, batch_size, |batch| {
        let measured = learner.evaluate(Weights::Live, &batch.samples())?;
        for (i, example) in batch.0.iter().enumerate() {
            let row = example.row();
            by_size.entry(row.input.vertices()).or_default().add(
                &measured.values[i],
                &row.target.utility,
                measured.entropy[i],
            );
        }
        Ok(())
    })?;
    Ok(json!(by_size
        .into_iter()
        .map(|(size, c)| (size, c.report()))
        .collect::<BTreeMap<_, _>>()))
}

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
    window: &Window,
    cache: &mut Cache,
    batch_size: usize,
) -> Result<Value> {
    let mut totals = BTreeMap::<String, Scores>::new();
    batches::visit(window, cache, Selection::Validation, batch_size, |batch| {
        let measured = learner.evaluate(weights, &batch.samples())?;
        for (i, example) in batch.0.iter().enumerate() {
            let row = example.row();
            let weight = f64::from(row.target.weight);
            let phase = ["early", "middle", "late"][row.phase];
            for name in [
                "overall".into(),
                format!("family.{}", example.family),
                format!("vertices.{}", row.input.vertices()),
                format!("prefix.{}", row.prefix),
                format!("phase.{phase}"),
            ] {
                let total = totals.entry(name).or_default();
                total.rows += 1;
                total.weight += weight;
                for (key, values) in &measured.losses {
                    *total.sums.entry(key.clone()).or_default() += values[i] * weight;
                }
                *total.sums.entry("uniformPolicy".into()).or_default() +=
                    (row.target.actions.len() as f64).ln() * weight;
            }
        }
        Ok(())
    })?;
    Ok(json!(totals
        .into_iter()
        .map(|(name, m)| (name, m.report()))
        .collect::<BTreeMap<_, _>>()))
}
