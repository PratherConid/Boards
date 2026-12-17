//! A search is a single sequential future. Its only suspension point is
//! an inference request. The caller explicitly drives it once per reply.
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

#[derive(Clone, Default)]
pub struct Port(Rc<Cell<Option<Request>>>);

pub struct Request {
    pub player: usize,
    pub input: Arc<Input>,
    reply: Rc<Cell<Option<Arc<Prediction>>>>,
}

impl Request {
    pub fn answer(self, prediction: Arc<Prediction>) {
        self.reply.set(Some(prediction));
    }
}

impl Port {
    pub async fn predict(&self, player: usize, input: Input) -> Arc<Prediction> {
        let reply = Rc::new(Cell::new(None));
        self.0.set(Some(Request {
            player,
            input: Arc::new(input),
            reply: Rc::clone(&reply),
        }));
        poll_fn(|_| reply.take().map_or(Poll::Pending, Poll::Ready)).await
    }
}

pub enum Step<T> {
    Evaluate(Request),
    Done(T),
}

pub struct Task<'a, T> {
    port: Port,
    future: Pin<Box<dyn Future<Output = Result<T>> + 'a>>,
}

impl<'a, T> Task<'a, T> {
    pub fn new<F>(run: impl FnOnce(Port) -> F) -> Self
    where
        F: Future<Output = Result<T>> + 'a,
    {
        let port = Port::default();
        let future = Box::pin(run(port.clone()));
        Self { port, future }
    }

    pub fn advance(&mut self) -> Result<Step<T>> {
        let mut cx = Context::from_waker(Waker::noop());
        match self.future.as_mut().poll(&mut cx) {
            Poll::Ready(result) => result.map(Step::Done),
            Poll::Pending => self
                .port
                .0
                .take()
                .map(Step::Evaluate)
                .ok_or_else(|| "Search is still waiting for a prediction.".into()),
        }
    }

    #[cfg(test)]
    pub fn run(
        mut self,
        mut predict: impl FnMut(usize, Arc<Input>) -> Result<Arc<Prediction>>,
    ) -> Result<T> {
        loop {
            match self.advance()? {
                Step::Done(output) => return Ok(output),
                Step::Evaluate(request) => {
                    let reply = predict(request.player, Arc::clone(&request.input))?;
                    request.answer(reply);
                }
            }
        }
    }
}
