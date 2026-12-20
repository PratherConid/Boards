//! One bounded exchange per batch. Both workers send a length-prefixed greeting.
use super::process::Process;
use crate::Result;
use std::{
    io::{BufReader, Read, Write},
    num::NonZeroU64,
    path::Path,
    process::{ChildStdin, ChildStdout, Command, Stdio},
};

pub(super) struct Pipe {
    process: Process,
    input: ChildStdin,
    output: BufReader<ChildStdout>,
    pub buffer: Vec<u8>,
}

impl Pipe {
    pub fn open(
        python: &str,
        script: &str,
        args: &[&str],
        timeout: Option<NonZeroU64>,
    ) -> Result<Self> {
        let script = Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("training")
            .join(script);
        let mut child = Command::new(python)
            .arg("-B")
            .arg(&script)
            .args(args)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .spawn()
            .map_err(|e| format!("Cannot launch '{python}' for {}: {e}", script.display()))?;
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
            // The worker sends its hello before waiting for an input batch.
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
