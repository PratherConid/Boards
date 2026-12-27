//! Only explicitly selected native programs receive a private pair of pipes.
use crate::Result;
use std::process::{Child, Command, Stdio};

pub(crate) fn spawn(command: &mut Command) -> Result<Child> {
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        command.creation_flags(0x08000000); // CREATE_NO_WINDOW
    }
    command
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .spawn()
        .map_err(|e| format!("Cannot launch {:?}: {e}", command.get_program()))
}

pub(super) fn stop(child: &mut Child) {
    let _ = child.kill();
    let _ = child.wait();
}
