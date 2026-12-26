//! The server owns the Python process. Each predictor holds an immutable
//! model description and shares its connection with all other predictors.
use crate::ai::python::{Resident, Server};
use napi::{
    bindgen_prelude::{AsyncTask, ToNapiValue, TypeName, Uint8Array},
    Env, Error, Result, Task,
};
use napi_derive::napi;
use std::{path::Path, sync::Arc};

#[napi]
pub struct NativeInference {
    server: Arc<Server>,
}

#[napi]
pub struct NativePredictor {
    resident: Arc<Resident>,
}

#[napi]
pub fn start_inference(
    python: String,
    script: String,
    device: String,
    concurrency: u32,
) -> AsyncTask<Job<NativeInference>> {
    background(move || {
        let server = Server::start(&python, Path::new(&script), device, concurrency)?;
        Ok(NativeInference {
            server: Arc::new(server),
        })
    })
}

#[napi]
impl NativeInference {
    #[napi(getter)]
    pub fn running(&self) -> bool {
        self.server.running()
    }

    #[napi]
    pub fn load(&self, slot: u32, bytes: Uint8Array) -> AsyncTask<Job<NativePredictor>> {
        let server = self.server.clone();
        background(move || {
            let resident = server.load(slot.into(), &bytes)?;
            Ok(NativePredictor {
                resident: Arc::new(resident),
            })
        })
    }

    #[napi]
    pub fn close(&self) -> AsyncTask<Job<()>> {
        let server = self.server.clone();
        background(move || {
            server.close();
            Ok(())
        })
    }
}

#[napi]
impl NativePredictor {
    #[napi]
    pub fn predict(&self, observation: String) -> AsyncTask<Job<String>> {
        let resident = self.resident.clone();
        background(move || {
            let input = serde_json::from_str(&observation)
                .map_err(|e| format!("Invalid observation: {e}"))?;
            let prediction = resident.predict(input)?;
            serde_json::to_string(&prediction).map_err(|e| e.to_string())
        })
    }
}

// Process startup, tensor conversion, I/O and shutdown all run off the
// event loop. Only the completed value crosses back to Node.
type Work<T> = Box<dyn FnOnce() -> crate::Result<T> + Send>;
pub struct Job<T>(Option<Work<T>>);

fn background<T: ToNapiValue + TypeName + Send + 'static>(
    work: impl FnOnce() -> crate::Result<T> + Send + 'static,
) -> AsyncTask<Job<T>> {
    AsyncTask::new(Job(Some(Box::new(work))))
}

impl<T: ToNapiValue + TypeName + Send + 'static> Task for Job<T> {
    type Output = T;
    type JsValue = T;

    fn compute(&mut self) -> Result<T> {
        let work = self.0.take().expect("Node runs a task once");
        work().map_err(Error::from_reason)
    }

    fn resolve(&mut self, _: Env, output: T) -> Result<T> {
        Ok(output)
    }
}
