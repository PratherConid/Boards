//! Full-duplex pipe to the interactive server. Only the reader matches
//! replies to tickets. Neither pipe direction waits for a forward pass.
use super::process;
use crate::Result;
use std::{
    collections::HashMap,
    io::{Read, Write},
    process::Child,
    sync::{mpsc, Arc, Mutex},
    thread,
    time::Duration,
};

struct Pending {
    limit: usize,
    reply: mpsc::Sender<Result<Vec<u8>>>,
}

struct Request {
    ticket: u64,
    slot: u64,
    op: u8,
    data: Vec<u8>,
}

struct Live {
    child: Child,
    writer: mpsc::Sender<Request>,
    next: u64,
    pending: HashMap<u64, Pending>,
}

struct State {
    live: Mutex<Option<Live>>,
}

impl State {
    fn stop(&self, reason: &str) {
        // Remove all handles together and release the lock before waiting
        // for the child. The other I/O thread may also observe its exit.
        let live = self.live.lock().unwrap().take();
        if let Some(mut live) = live {
            process::stop(&mut live.child);
            for pending in live.pending.into_values() {
                let _ = pending.reply.send(Err(reason.into()));
            }
        }
    }

    fn receive(&self, output: &mut impl Read) -> Result<()> {
        let mut header = [0; 17];
        output
            .read_exact(&mut header)
            .map_err(|e| format!("Inference worker stopped: {e}"))?;
        let ticket = u64::from_le_bytes(header[..8].try_into().unwrap());
        let size = u64::from_le_bytes(header[9..].try_into().unwrap());
        let limit = {
            let state = self.live.lock().unwrap();
            let request = state
                .as_ref()
                .and_then(|live| live.pending.get(&ticket))
                .ok_or("Unknown inference ticket.")?;
            match header[8] {
                0 => 0, // Python has already logged the exception.
                1 => request.limit,
                _ => return Err("Invalid inference reply status.".into()),
            }
        };
        if size > limit as u64 {
            return Err("Oversized inference reply.".into());
        }
        let mut data = vec![0; size as usize];
        output
            .read_exact(&mut data)
            .map_err(|e| format!("Incomplete inference reply: {e}"))?;
        let result = if header[8] == 1 {
            Ok(data)
        } else {
            Err("Inference operation failed. See Python diagnostics.".into())
        };
        if let Some(live) = self.live.lock().unwrap().as_mut() {
            let pending = live
                .pending
                .remove(&ticket)
                .ok_or("Unknown inference ticket.")?;
            let _ = pending.reply.send(result);
        }
        Ok(())
    }
}

pub(super) struct Connection {
    state: Arc<State>,
}

impl Connection {
    pub fn start(mut child: Child) -> Self {
        let mut input = child.stdin.take().unwrap();
        let mut output = child.stdout.take().unwrap();
        let (writer, outgoing) = mpsc::channel::<Request>();
        let state = Arc::new(State {
            live: Mutex::new(Some(Live {
                child,
                writer,
                next: 0,
                pending: HashMap::new(),
            })),
        });
        let sending = state.clone();
        thread::spawn(move || {
            for request in outgoing {
                let mut header = [0; 25];
                header[..8].copy_from_slice(&request.ticket.to_le_bytes());
                header[8..16].copy_from_slice(&request.slot.to_le_bytes());
                header[16] = request.op;
                header[17..].copy_from_slice(&(request.data.len() as u64).to_le_bytes());
                if let Err(e) = input
                    .write_all(&header)
                    .and_then(|_| input.write_all(&request.data))
                {
                    sending.stop(&format!("Cannot send inference request: {e}"));
                    return;
                }
            }
        });
        let reading = state.clone();
        thread::spawn(move || loop {
            if let Err(error) = reading.receive(&mut output) {
                reading.stop(&error);
                return;
            }
        });
        Self { state }
    }

    pub fn running(&self) -> bool {
        self.state.live.lock().unwrap().is_some()
    }

    pub fn call(&self, op: u8, slot: u64, data: Vec<u8>, limit: usize) -> Result<Vec<u8>> {
        let (reply, result) = mpsc::channel();
        let queued = {
            let mut state = self.state.live.lock().unwrap();
            let live = state.as_mut().ok_or("Inference worker closed.")?;
            let ticket = live.next;
            live.next += 1;
            live.pending.insert(ticket, Pending { limit, reply });
            live.writer.send(Request {
                ticket,
                slot,
                op,
                data,
            })
        };
        if queued.is_err() {
            self.state.stop("Inference writer closed.");
        }
        // This also bounds blocked writes. A stalled process loses all slots.
        result.recv_timeout(Duration::from_secs(120)).map_err(|_| {
            self.state.stop("Inference worker timed out.");
            "Inference worker timed out."
        })?
    }

    pub fn close(&self) {
        self.state.stop("Inference worker closed.");
    }
}

impl Drop for Connection {
    fn drop(&mut self) {
        self.close();
    }
}
