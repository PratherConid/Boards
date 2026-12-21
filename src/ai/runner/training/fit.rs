//! Rust chooses the examples and update schedule. Gradients, optimizer
//! tensors and the reference network remain in the learner process.
use super::{
    batches::{self, Selection},
    data::window::Window,
    files,
    logging::Log,
    metrics,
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

    pub fn restore(mut learner: Learner, work: &Iteration, lr: Option<f64>) -> Result<Self> {
        let mut state: State = files::read(&work.folder.join("state.json"))?;
        learner.restore(&work.folder.join("state.pt"))?;
        if let Some(rate) = lr {
            state.learning_rate = rate;
        }
        Ok(Self { learner, state })
    }

    pub fn save(&mut self, work: &Iteration) -> Result<()> {
        files::save(&work.folder.join("state.json"), &self.state)?;
        files::stage(&work.folder.join("state.pt"), |path| {
            Ok(self.learner.save_state(path)?)
        })
    }

    pub fn totals(&self) -> (usize, usize) {
        (self.state.steps, self.state.samples)
    }

    pub fn optimize(&mut self, settings: &Settings, window: &mut Window, log: Log) -> Result<Fit> {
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
            state.steps,
            cfg.samples_per_fresh,
        )?;
        let lr = state.learning_rate;
        let mut display = log.fitting(cfg, lr, state.samples, start);
        let mut steps = 0;
        while steps < cfg.steps {
            let batch = window.draw(&mut draws, cfg.batch)?;
            if batch.is_empty() {
                break;
            }
            if steps == 0 && cfg.surprise {
                learner.freeze(Some(weights))?;
            }
            let orientation = if cfg.augment_grid {
                Some(batches::orientation(
                    settings.grid.as_ref().ok_or("Missing orientation grid.")?,
                    settings.seed,
                    state.steps,
                ))
            } else {
                None
            };
            learner.train_step(
                &batch,
                Step {
                    lr,
                    ownership: cfg.ownership,
                    value_targets: cfg.value_targets,
                    groups: batches::groups(&batch),
                    orientation,
                },
            )?;
            steps += 1;
            state.steps += 1;
            if display.due(steps, &draws) {
                display.report(&learner.metrics(false)?, &draws, false);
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
        let mut stats = learner.metrics(true)?;
        if stats.steps != steps || stats.loss.is_some() != trained {
            return Err("Learner diagnostics disagree with optimizer updates.".into());
        }
        display.report(&stats, &draws, true);
        let mut training = draws.finish();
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
        let validation = if trained {
            let report = metrics::validation(learner, weights, window, cfg.batch)?;
            if cfg.validation > 0. || report.get("overall").is_some() {
                log.validation(&report, cfg.ownership > 0.);
            }
            report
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
        window: &mut Window,
        weights: Weights,
    ) -> Result<()> {
        let provenance = json!({"sources":run.catalog.sources,"utility":run.settings.utility,
        "drawsThisRun":self.state.sampler.exposure,
        "offline":!run.retrain.is_empty(),"warmStart":run.warm});
        files::stage(&work.folder.join("candidate.pt"), |path| {
            Ok(self
                .learner
                .save_weights(weights, path, json!({"training":provenance}))?)
        })?;
        window.visit(Selection::Export, 4, |batch| {
            files::stage(&work.folder.join("candidate.onnx"), |path| {
                Ok(self
                    .learner
                    .export_onnx(weights, path, provenance.clone(), batch)?)
            })
        })
    }
}
