//! One bounded exchange per batch. Both workers send a length-prefixed greeting.
use crate::ai::process;
use crate::Result;
use std::{
    io::{BufReader, Read, Write},
    num::NonZeroU64,
    path::Path,
    process::{Child, ChildStdin, ChildStdout},
    sync::mpsc::{sync_channel, SyncSender},
    thread::{self, JoinHandle},
    time::Duration,
};

pub(in crate::ai) struct Pipe {
    process: Process,
    input: ChildStdin,
    output: BufReader<ChildStdout>,
    pub buffer: Vec<u8>,
}

impl Pipe {
    pub fn open(
        python: &str,
        script: &Path,
        args: &[&str],
        timeout: Option<NonZeroU64>,
    ) -> Result<Self> {
        let mut child = super::spawn(python, script, args)?;
        let output = BufReader::new(child.stdout.take().unwrap());
        Ok(Self {
            input: child.stdin.take().unwrap(),
            process: Process::new(child, timeout),
            output,
            buffer: vec![],
        })
    }

    pub fn exchange(&mut self, limit: usize) -> Result<&[u8]> {
        self.process.exchange(|| {
            self.input
                .write_all(&self.buffer)
                .map_err(|e| format!("Cannot send tensor batch: {e}"))?;
            let mut size = [0; 8];
            self.output
                .read_exact(&mut size)
                .map_err(|e| format!("Neural worker stopped: {e}"))?;
            let size = u64::from_le_bytes(size);
            if size > limit as u64 {
                return Err("Oversized neural reply.".into());
            }
            self.buffer.resize(size as usize, 0);
            self.output
                .read_exact(&mut self.buffer)
                .map_err(|e| format!("Incomplete neural reply: {e}"))
        })?;
        Ok(&self.buffer)
    }
}

// The runner has one exchange in flight. The optional deadline includes
// blocked writes and never expires while the process is idle.
enum Process {
    Direct(Child),
    Watched {
        pulse: Option<SyncSender<()>>,
        watcher: Option<JoinHandle<()>>,
        timeout: NonZeroU64,
    },
}

impl Process {
    fn new(mut child: Child, timeout: Option<NonZeroU64>) -> Self {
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
            process::stop(&mut child);
        });
        Self::Watched {
            pulse: Some(pulse),
            watcher: Some(watcher),
            timeout,
        }
    }

    fn exchange<T>(&self, operation: impl FnOnce() -> Result<T>) -> Result<T> {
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
            Self::Direct(child) => process::stop(child),
            Self::Watched { pulse, watcher, .. } => {
                drop(pulse.take());
                if let Some(thread) = watcher.take() {
                    let _ = thread.join();
                }
            }
        }
    }
}
