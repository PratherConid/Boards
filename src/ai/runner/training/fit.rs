//! Rust chooses the examples and update schedule. Gradients, optimizer
//! tensors and the reference network remain in the learner process.
use super::{
    batches::{self, Selection},
    checkpoint,
    data::window::Window,
    files,
    logging::Log,
    metrics,
    run::Run,
    runner::learner::{Learner, Step},
    sampling::{self, Draws},
    settings::Settings,
    store::Store,
    Result,
};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{path::Path, time::Instant};

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct State {
    sampler: sampling::State,
    learning_rate: f64,
    steps: usize,
    samples: usize,
}

impl State {
    pub fn new(cfg: &Settings) -> Self {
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
}

impl State {
    pub fn set_learning_rate(&mut self, rate: f64) {
        self.learning_rate = rate;
    }

    fn provenance(&self, run: &Run) -> Value {
        json!({"utility":run.settings.utility, "drawsThisRun":self.sampler.decisions,
            "offline":run.offline(),"warmStart":run.warm})
    }

    pub fn save(&self, learner: &mut Learner, store: &Store, n: usize, run: &Run) -> Result<()> {
        let metadata = json!({"training":self.provenance(run)});
        files::stage(
            &store.root.join(checkpoint::staged(n, "optimizer.pt")),
            |optimizer| {
                files::stage(
                    &store.root.join(checkpoint::staged(n, "model.pt")),
                    |model| Ok(learner.save_state(optimizer, model, metadata)?),
                )
            },
        )
    }

    pub fn totals(&self) -> (usize, usize) {
        (self.steps, self.samples)
    }

    pub fn pending_game(&self) -> Option<usize> {
        self.sampler.pending.as_ref().map(|draw| draw.id)
    }

    pub fn optimize(
        &mut self,
        learner: &mut Learner,
        settings: &Settings,
        window: &Window,
        log: Log,
    ) -> Result<Fit> {
        let cfg = &settings.training;
        let start = Instant::now();
        let mut draws = Draws::new(&mut self.sampler, window, self.steps, cfg)?;
        let lr = self.learning_rate;
        let mut display = log.fitting(cfg, lr, self.samples, start);
        let mut steps = 0;
        while steps < cfg.steps {
            let batch = window.draw(&mut draws, cfg.batch)?;
            if batch.is_empty() {
                break;
            }
            if steps == 0 && cfg.surprise {
                learner.freeze(true)?;
            }
            let orientation = if cfg.augment_grid {
                Some(batches::orientation(
                    settings.grid.as_ref().ok_or("Missing orientation grid.")?,
                    settings.seed,
                    self.steps,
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
                    orientation,
                },
            )?;
            steps += 1;
            self.steps += 1;
            if display.due(steps, &draws) {
                display.report(&learner.metrics(false)?, &draws, false);
            }
        }
        let trained = steps > 0;
        if trained {
            if cfg.surprise {
                learner.freeze(false)?;
            }
            self.learning_rate *= cfg.decay;
        }
        self.samples += draws.used;
        let mut stats = learner.metrics(true)?;
        if stats.steps != steps || stats.loss.is_some() != trained {
            return Err("Learner diagnostics disagree with optimizer updates.".into());
        }
        display.report(&stats, &draws, true);
        let mut training = draws.finish();
        training["steps"] = json!(steps);
        training["loss"] = json!(stats.loss);
        training
            .as_object_mut()
            .unwrap()
            .append(&mut stats.measurements);
        training["seconds"] = json!(start.elapsed().as_secs_f64());
        training["learningRate"] = json!(lr);
        training["totalSteps"] = json!(self.steps);
        training["totalSamples"] = json!(self.samples);
        let validation = if trained {
            let report = metrics::validation(learner, window, cfg.batch)?;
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
        })
    }

    pub fn export_onnx(
        &self,
        learner: &mut Learner,
        run: &Run,
        path: &Path,
        window: &Window,
    ) -> Result<()> {
        let provenance = self.provenance(run);
        window.visit(Selection::Export, 4, |batch| {
            files::stage(path, |path| {
                Ok(learner.export_onnx(path, provenance.clone(), batch)?)
            })
        })
    }
}
