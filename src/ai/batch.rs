//! One evaluator serves independent game threads. Only feature buffers
//! cross the queue. Game states (including Rc and RefCell) stay local.
use super::model::{Inference, Input, Metrics, Prediction};
use crate::Result;
use std::{
    sync::{
        mpsc::{sync_channel, SyncSender},
        Arc,
    },
    thread::{self, JoinHandle},
};

type Request = (Input, SyncSender<Arc<Prediction>>);

#[derive(Clone)]
pub struct Client(SyncSender<Request>);

impl Client {
    pub fn predict(&self, input: Input) -> Result<Arc<Prediction>> {
        let (tx, rx) = sync_channel(1);
        self.0.send((input, tx)).map_err(|_| "Evaluator stopped.")?;
        rx.recv().map_err(|_| "Evaluator stopped.".into())
    }
}

pub fn serve(mut inference: Inference, batch_size: usize) -> (Client, JoinHandle<Metrics>) {
    let (tx, rx) = sync_channel::<Request>(batch_size);
    let worker = thread::spawn(move || {
        while let Ok(first) = rx.recv() {
            let (inputs, clients): (Vec<_>, Vec<_>) = std::iter::once(first)
                .chain(rx.try_iter())
                .take(batch_size)
                .unzip();
            for (answer, client) in inference.batch(inputs).into_iter().zip(clients) {
                let _ = client.send(answer);
            }
        }
        inference.metrics
    });
    (Client(tx), worker)
}
