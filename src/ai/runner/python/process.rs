//! Own and reap exactly one inference worker. The optional deadline covers a
//! whole pipe exchange, including a blocked write, but never an idle service.
use crate::Result;
use std::{
    num::NonZeroU64,
    process::Child,
    sync::mpsc::{sync_channel, SyncSender},
    thread::{self, JoinHandle},
    time::Duration,
};

pub(super) enum Process {
    Direct(Child),
    Watched {
        pulse: Option<SyncSender<()>>,
        watcher: Option<JoinHandle<()>>,
        timeout: NonZeroU64,
    },
}

fn stop(child: &mut Child) {
    let _ = child.kill();
    let _ = child.wait();
}

impl Process {
    pub(super) fn new(mut child: Child, timeout: Option<NonZeroU64>) -> Self {
        let Some(timeout) = timeout else {
            return Self::Direct(child);
        };
        let (pulse, rx) = sync_channel(0);
        let watcher = thread::spawn(move || {
            // A start pulse arms the deadline. Its partner disarms it.
            while rx.recv().is_ok() {
                if rx
                    .recv_timeout(Duration::from_millis(timeout.get()))
                    .is_err()
                {
                    break;
                }
            }
            stop(&mut child);
        });
        Self::Watched {
            pulse: Some(pulse),
            watcher: Some(watcher),
            timeout,
        }
    }

    pub(super) fn exchange<T>(&self, operation: impl FnOnce() -> Result<T>) -> Result<T> {
        let Self::Watched {
            pulse: Some(tx),
            timeout,
            ..
        } = self
        else {
            return operation();
        };
        let signal = || {
            tx.send(())
                .map_err(|_| format!("Inference worker timed out after {timeout} ms."))
        };
        signal()?;
        let reply = operation();
        signal()?;
        reply
    }
}

impl Drop for Process {
    fn drop(&mut self) {
        match self {
            Self::Direct(child) => stop(child),
            Self::Watched { pulse, watcher, .. } => {
                drop(pulse.take());
                if let Some(thread) = watcher.take() {
                    let _ = thread.join();
                }
            }
        }
    }
}
