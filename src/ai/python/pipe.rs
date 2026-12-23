//! One bounded exchange per batch. Both workers send a length-prefixed greeting.
use super::process::Process;
use crate::Result;
use std::{
    io::{BufReader, Read, Write},
    num::NonZeroU64,
    path::Path,
    process::{ChildStdin, ChildStdout, Command, Stdio},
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
        let mut command = Command::new(python);
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            command.creation_flags(0x08000000); // CREATE_NO_WINDOW
        }
        let mut child = command
            .arg("-B")
            .arg(script)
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
        self.exchange_with(limit, &[])
    }

    pub(super) fn exchange_with(&mut self, limit: usize, payload: &[u8]) -> Result<&[u8]> {
        self.process.exchange(|| {
            self.input
                .write_all(&self.buffer)
                .and_then(|_| self.input.write_all(payload))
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
