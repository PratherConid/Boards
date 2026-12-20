//! Rust chooses the examples and update schedule. Gradients, optimizer
//! tensors and the reference network remain in the learner process.
use super::{
    batches::{self, Batch, Selection},
    data::{features::Cache, window::Window},
    files, metrics,
    run::Run,
    runner::python::{Learner, Step, Weights},
    sampling::{self, Draws},
    settings::Settings,
    store::Iteration,
    Result,
};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::time::Instant;

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct State {
    sampler: sampling::State,
    learning_rate: f64,
    steps: usize,
    samples: usize,
}

impl State {
    fn new(cfg: &Settings) -> Self {
        Self {
            sampler: sampling::State::new(cfg.seed),
            learning_rate: cfg.training.learning_rate,
            steps: 0,
            samples: 0,
        }
    }
}

pub struct Fit {
    pub trained: bool,
    pub training: Value,
    pub validation: Value,
    pub weights: Weights,
}

pub struct Trainer {
    learner: Learner,
    state: State,
}

impl Trainer {
    pub fn new(learner: Learner, cfg: &Settings) -> Self {
        Self {
            learner,
            state: State::new(cfg),
        }
    }

    pub fn restore(mut learner: Learner, work: &Iteration, digest: &str) -> Result<Self> {
        let state = files::read(&work.folder.join("state.json"))?;
        learner.restore(&work.folder.join("state.pt"), digest)?;
        Ok(Self { learner, state })
    }

    pub fn save(&mut self, work: &Iteration) -> Result<()> {
        files::save(&work.folder.join("state.json"), &self.state)?;
        files::stage(&work.folder.join("state.pt"), |path| {
            Ok(self.learner.save_state(path)?)
        })
    }

    pub fn optimize(
        &mut self,
        settings: &Settings,
        window: &Window,
        cache: &mut Cache,
    ) -> Result<Fit> {
        let Self { learner, state } = self;
        let cfg = &settings.training;
        let weights = if cfg.average_decay > 0. {
            Weights::Averaged
        } else {
            Weights::Live
        };
        let start = Instant::now();
        let mut draws = Draws::new(
            &mut state.sampler,
            window,
            cfg.samples_per_fresh,
            cfg.sample_by,
        )?;
        let lr = state.learning_rate;
        let mut calibration = None;
        let mut steps = 0;
        while steps < cfg.steps {
            let Some(batch) = Batch::draw(&mut draws, cache, cfg.batch)? else {
                break;
            };
            if steps == 0 && cfg.surprise {
                learner.freeze(Some(weights))?;
            }
            let measure = state.steps == 0;
            let before = if measure {
                Some(metrics::calibration(learner, window, cache, cfg.batch)?)
            } else {
                None
            };
            let orientation = if cfg.augment_grid {
                Some(batches::orientation(
                    settings.grid.as_ref().ok_or("Missing orientation grid.")?,
                    settings.seed,
                    state.steps,
                ))
            } else {
                None
            };
            let norm = learner.train_step(
                &batch.samples(),
                Step {
                    lr,
                    ownership: cfg.ownership,
                    value_targets: cfg.value_targets,
                    groups: batch.groups(),
                    orientation,
                    measure,
                },
            )?;
            steps += 1;
            state.steps += 1;
            if let Some(before) = before {
                let after = metrics::calibration(learner, window, cache, cfg.batch)?;
                calibration = Some(json!({"before":before,"after":after,"updateNorm":norm}));
            }
        }
        let trained = steps > 0;
        if trained {
            if cfg.surprise {
                learner.freeze(None)?;
            }
            state.learning_rate *= cfg.decay;
        }
        state.samples += draws.used;
        let mut training = draws.finish();
        let mut stats = learner.metrics()?;
        if stats.steps != steps || stats.loss.is_some() != trained {
            return Err("Learner diagnostics disagree with optimizer updates.".into());
        }
        training["steps"] = json!(steps);
        training["loss"] = json!(stats.loss);
        if let Some(groups) = stats.group_weights {
            training["familyWeight"] = json!(groups);
        }
        training
            .as_object_mut()
            .unwrap()
            .append(&mut stats.measurements);
        training["seconds"] = json!(start.elapsed().as_secs_f64());
        training["learningRate"] = json!(lr);
        training["totalSteps"] = json!(state.steps);
        training["totalSamples"] = json!(state.samples);
        if let Some(report) = calibration {
            training["initialCalibration"] = report;
        }
        let validation = if trained {
            metrics::validation(learner, weights, window, cache, cfg.batch)?
        } else {
            json!({})
        };
        Ok(Fit {
            trained,
            training,
            validation,
            weights,
        })
    }

    pub fn export(
        &mut self,
        run: &Run,
        work: &Iteration,
        window: &Window,
        cache: &mut Cache,
        weights: Weights,
    ) -> Result<()> {
        let sources = run
            .catalog
            .sources
            .iter()
            .map(|s| json!({"family":s.family,"recipe":s.recipe,"keys":s.keys}))
            .collect::<Vec<_>>();
        let alternatives = run
            .catalog
            .alternatives
            .iter()
            .map(|s| &s.keys)
            .collect::<Vec<_>>();
        let provenance = json!({"sources":sources,"alternatives":alternatives,"drawsThisRun":self.state.sampler.exposure,
        "offline":!run.retrain.is_empty(),"warmStart":run.warm.is_some()});
        files::stage(&work.folder.join("candidate.pt"), |path| {
            Ok(self.learner.save_weights(
                weights,
                path,
                json!({"splitHistory":window.history,"data":"../data","training":provenance}),
            )?)
        })?;
        batches::visit(window, cache, Selection::Export, 4, |batch| {
            files::stage(&work.folder.join("candidate.onnx"), |path| {
                Ok(self
                    .learner
                    .export_onnx(weights, path, provenance.clone(), &batch.samples())?)
            })
        })
    }
}
