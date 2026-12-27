//! A search awaits predictions from its own model. Interactive hosts drive
//! a single search explicitly. Runner games await a shared batching queue.
use super::tensors::{Input, Prediction};
use crate::Result;
use std::{
    cell::Cell,
    future::{poll_fn, Future},
    pin::Pin,
    rc::Rc,
    sync::Arc,
    task::{Context, Poll, Waker},
};

type Outbox = Rc<Cell<Option<Request>>>;

pub enum Port {
    Host(Outbox),
    #[cfg(all(feature = "training", not(target_arch = "wasm32")))]
    Batch(Arc<super::batch::Queue>),
}

pub struct Request {
    pub input: Arc<Input>,
    reply: Rc<Cell<Option<Arc<Prediction>>>>,
}

impl Request {
    pub fn answer(self, prediction: Arc<Prediction>) {
        self.reply.set(Some(prediction));
    }
}

impl Port {
    pub async fn predict(&self, input: Input) -> Result<Arc<Prediction>> {
        let outbox = match self {
            Self::Host(outbox) => outbox,
            #[cfg(all(feature = "training", not(target_arch = "wasm32")))]
            Self::Batch(queue) => return queue.predict(input).await,
        };
        let reply = Rc::new(Cell::new(None));
        outbox.set(Some(Request {
            input: Arc::new(input),
            reply: Rc::clone(&reply),
        }));
        Ok(poll_fn(|_| reply.take().map_or(Poll::Pending, Poll::Ready)).await)
    }
}

pub enum Step<T> {
    Evaluate(Request),
    Done(T),
}

pub struct Task<'a, T> {
    outbox: Outbox,
    future: Pin<Box<dyn Future<Output = Result<T>> + 'a>>,
}

impl<'a, T> Task<'a, T> {
    pub fn new<F>(run: impl FnOnce(Port) -> F) -> Self
    where
        F: Future<Output = Result<T>> + 'a,
    {
        let outbox = Outbox::default();
        let future = Box::pin(run(Port::Host(outbox.clone())));
        Self { outbox, future }
    }

    pub fn advance(&mut self) -> Result<Step<T>> {
        let mut cx = Context::from_waker(Waker::noop());
        match self.future.as_mut().poll(&mut cx) {
            Poll::Ready(result) => result.map(Step::Done),
            Poll::Pending => self
                .outbox
                .take()
                .map(Step::Evaluate)
                .ok_or_else(|| "Search is still waiting for a prediction.".into()),
        }
    }

    #[cfg(test)]
    pub fn without_inference(mut self) -> Result<T> {
        match self.advance()? {
            Step::Done(output) => Ok(output),
            Step::Evaluate(_) => Err("Unexpected neural inference.".into()),
        }
    }
}
