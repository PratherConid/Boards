//! One child with many requests in flight. Each wire format owns its framing
//! and validation. The transport owns tickets, deadlines and process lifetime.
use super::process;
use crate::Result;
use futures::{
    channel::oneshot,
    future::{select, Either},
};
use futures_timer::Delay;
use std::{
    collections::BTreeMap,
    io::{self, BufRead, BufReader, BufWriter, Write},
    process::Child,
    sync::{mpsc, Arc, Mutex},
    thread,
    time::Duration,
};

pub(crate) trait Protocol: 'static {
    const NAME: &'static str;
    type Request: Send;
    type Expected: Copy + Send;
    type Reply: Send;

    fn write(out: &mut impl Write, ticket: u64, request: Self::Request) -> io::Result<()>;

    // A framing error closes the connection. An individual request can also
    // fail without disrupting its peers. Check lengths before reading payloads.
    fn read(
        input: &mut impl BufRead,
        expected: impl Fn(u64) -> Result<Self::Expected>,
    ) -> Result<(u64, Result<Self::Reply>)>;
}

struct Pending<P: Protocol> {
    expected: P::Expected,
    reply: oneshot::Sender<Result<P::Reply>>,
}

struct Live<P: Protocol> {
    child: Child,
    writer: mpsc::Sender<(u64, P::Request)>,
    next: u64,
    pending: BTreeMap<u64, Pending<P>>,
}

struct State<P: Protocol>(Mutex<Option<Live<P>>>);

impl<P: Protocol> State<P> {
    fn stop(&self, reason: &str) {
        // Both pipe threads may see an exit. Reap the child exactly once
        // and release the lock before waiting on it or waking callers.
        let live = self.0.lock().unwrap().take();
        if let Some(mut live) = live {
            process::stop(&mut live.child);
            for pending in live.pending.into_values() {
                let _ = pending.reply.send(Err(format!("{}: {reason}", P::NAME)));
            }
        }
    }

    fn receive(&self, input: &mut impl BufRead) -> Result<()> {
        let (ticket, result) = P::read(input, |id| {
            let state = self.0.lock().unwrap();
            state
                .as_ref()
                .and_then(|c| c.pending.get(&id))
                .map(|p| p.expected)
                .ok_or_else(|| format!("Unknown reply ticket {id}."))
        })?;
        let pending = self
            .0
            .lock()
            .unwrap()
            .as_mut()
            .and_then(|c| c.pending.remove(&ticket))
            .ok_or_else(|| format!("Unexpected reply ticket {ticket}."))?;
        let _ = pending.reply.send(result);
        Ok(())
    }
}

pub(crate) struct Connection<P: Protocol> {
    state: Arc<State<P>>,
    timeout: Duration,
}

impl<P: Protocol> Connection<P> {
    pub fn start(mut child: Child, timeout: Duration) -> Self {
        let mut input = BufWriter::new(child.stdin.take().unwrap());
        let mut output = BufReader::new(child.stdout.take().unwrap());
        let (writer, outgoing) = mpsc::channel();
        let state = Arc::new(State(Mutex::new(Some(Live::<P> {
            child,
            writer,
            next: 0,
            pending: BTreeMap::new(),
        }))));
        let sending = state.clone();
        thread::spawn(move || {
            for (ticket, request) in outgoing {
                if let Err(e) = P::write(&mut input, ticket, request).and_then(|_| input.flush()) {
                    sending.stop(&format!("Cannot send request: {e}"));
                    break;
                }
            }
        });
        let reading = state.clone();
        thread::spawn(move || loop {
            if let Err(error) = reading.receive(&mut output) {
                reading.stop(&error);
                break;
            }
        });
        Self { state, timeout }
    }

    pub fn running(&self) -> bool {
        self.state.0.lock().unwrap().is_some()
    }

    pub async fn request(&self, request: P::Request, expected: P::Expected) -> Result<P::Reply> {
        let (reply, result) = oneshot::channel();
        let queued = {
            let mut state = self.state.0.lock().unwrap();
            let live = state
                .as_mut()
                .ok_or_else(|| format!("{} closed.", P::NAME))?;
            let ticket = live.next;
            live.next += 1;
            live.pending.insert(ticket, Pending { expected, reply });
            live.writer.send((ticket, request))
        };
        if queued.is_err() {
            self.state.stop("Writer closed.");
        }
        // Include a blocked write in the deadline. A failed process must
        // release all outstanding games, including those on other threads.
        match select(result, Delay::new(self.timeout)).await {
            Either::Left((reply, _)) => reply.map_err(|_| format!("{} stopped.", P::NAME))?,
            Either::Right(_) => {
                self.state.stop("Request timed out.");
                Err(format!("{} timed out after {:?}.", P::NAME, self.timeout))
            }
        }
    }

    pub fn close(&self) {
        self.state.stop("Connection closed.");
    }

    /// A completed match gives the engine EOF so it can finish its own
    /// accounting. Canceled matches and failed requests still stop immediately.
    #[cfg(feature = "training")]
    pub fn finish(self) -> Result<()> {
        use wait_timeout::ChildExt;
        let mut live = self
            .state
            .0
            .lock()
            .unwrap()
            .take()
            .ok_or_else(|| format!("{} closed early.", P::NAME))?;
        drop(live.writer);
        match live.child.wait_timeout(Duration::from_secs(10)) {
            Ok(Some(status)) if status.success() => Ok(()),
            Ok(Some(status)) => Err(format!("{} exited with {status}.", P::NAME)),
            other => {
                process::stop(&mut live.child);
                let reason = other
                    .err()
                    .map_or_else(|| "shutdown timed out".into(), |e| e.to_string());
                Err(format!("{}: {reason}.", P::NAME))
            }
        }
    }
}

impl<P: Protocol> Drop for Connection<P> {
    fn drop(&mut self) {
        self.close();
    }
}
