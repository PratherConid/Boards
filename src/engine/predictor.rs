//! A native server owns one instance per resident model. Pipe I/O and
//! process startup run off the Node event loop, including the first load.
use crate::ai::python::{Model, Predictor};
use napi::{
    bindgen_prelude::{AsyncTask, Uint8Array},
    Env, Error, Result, Task,
};
use napi_derive::napi;
use std::{
    num::NonZeroU64,
    path::PathBuf,
    sync::{Arc, Mutex},
};

struct Session {
    worker: Predictor,
    model: Model,
}

#[napi]
pub struct NativePredictor {
    session: Option<Arc<Mutex<Session>>>,
}

pub struct Load {
    python: String,
    script: PathBuf,
    device: String,
    bytes: Uint8Array,
}

#[napi]
pub fn load_predictor(
    python: String,
    script: String,
    device: String,
    bytes: Uint8Array,
) -> AsyncTask<Load> {
    AsyncTask::new(Load {
        python,
        script: script.into(),
        device,
        bytes,
    })
}

impl Task for Load {
    type Output = NativePredictor;
    type JsValue = NativePredictor;

    fn compute(&mut self) -> Result<NativePredictor> {
        // A failed child must not hold a server search or shutdown forever.
        let (worker, model) = Predictor::from_onnx(
            &self.python,
            &self.script,
            &self.device,
            &self.bytes,
            NonZeroU64::new(120_000),
        )
        .map_err(Error::from_reason)?;
        Ok(NativePredictor {
            session: Some(Arc::new(Mutex::new(Session { worker, model }))),
        })
    }

    fn resolve(&mut self, _: Env, output: Self::Output) -> Result<Self::JsValue> {
        Ok(output)
    }
}

pub struct Predict {
    session: Arc<Mutex<Session>>,
    observation: String,
}

pub struct Close(Option<Arc<Mutex<Session>>>);

#[napi]
impl NativePredictor {
    #[napi]
    pub fn predict(&self, observation: String) -> Result<AsyncTask<Predict>> {
        let session = self
            .session
            .clone()
            .ok_or_else(|| Error::from_reason("Predictor closed."))?;
        Ok(AsyncTask::new(Predict {
            session,
            observation,
        }))
    }

    #[napi]
    pub fn close(&mut self) -> AsyncTask<Close> {
        AsyncTask::new(Close(self.session.take()))
    }
}

impl Task for Close {
    type Output = ();
    type JsValue = ();

    fn compute(&mut self) -> Result<()> {
        // Releasing a CUDA session includes waiting for the child to exit.
        drop(self.0.take());
        Ok(())
    }

    fn resolve(&mut self, _: Env, _: ()) -> Result<()> {
        Ok(())
    }
}

impl Task for Predict {
    type Output = String;
    type JsValue = String;

    fn compute(&mut self) -> Result<String> {
        let input = serde_json::from_str(&self.observation)
            .map_err(|e| Error::from_reason(format!("Invalid observation: {e}")))?;
        // The play and analysis lanes can share a model. A pipe carries
        // exactly one complete exchange at a time.
        let mut session = self
            .session
            .lock()
            .map_err(|_| Error::from_reason("Predictor stopped."))?;
        let Session { worker, model } = &mut *session;
        let prediction = worker.predict(model, input).map_err(Error::from_reason)?;
        serde_json::to_string(&prediction).map_err(|e| Error::from_reason(e.to_string()))
    }

    fn resolve(&mut self, _: Env, output: Self::Output) -> Result<Self::JsValue> {
        Ok(output)
    }
}
