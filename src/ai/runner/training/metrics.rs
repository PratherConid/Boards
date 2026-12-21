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

    fn report(self, heads: usize) -> Value {
        let games = self.games as f64;
        let n = games * self.values.len() as f64;
        // At most one class per distribution can exceed 0.95. Count that
        // prediction once, with the same denominator as a scalar head.
        let predictions = games * heads as f64;
        let mean = |values: Vec<f64>| values.into_iter().map(|v| v / games).collect::<Vec<_>>();
        json!({"games":self.games,"meanValue":mean(self.values),"meanTarget":mean(self.targets),
            "meanSquaredError":self.error/n,"saturatedFraction":self.saturated as f64/predictions,
            "normalizedPolicyEntropy":self.entropy/games})
    }
}

pub fn calibration(learner: &mut Learner, window: &mut Window, batch_size: usize) -> Result<Value> {
    let mut by_size = BTreeMap::<usize, Calibration>::new();
    window.visit(Selection::Calibration, batch_size, |batch| {
        let measured = learner.evaluate(Weights::Live, batch)?;
        for (i, pick) in batch.iter().enumerate() {
            by_size
                .entry(pick.game.topology.vertices())
                .or_default()
                .add(
                    &measured.values[i],
                    &pick.decision().outcomes,
                    measured.entropy[i],
                );
        }
        Ok(())
    })?;
    let heads = window.records.model.contract.layout.outputs.values.len();
    Ok(json!(by_size
        .into_iter()
        .map(|(size, c)| (size, c.report(heads)))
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
    window: &mut Window,
    batch_size: usize,
) -> Result<Value> {
    let mut totals = BTreeMap::<String, Scores>::new();
    window.visit(Selection::Validation, batch_size, |batch| {
        let measured = learner.evaluate(weights, batch)?;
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
                for (key, values) in &measured.losses {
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
