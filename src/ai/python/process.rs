//! Launch and reap Python workers for both native hosts.
use crate::Result;
use std::{
    path::Path,
    process::{Child, Command, Stdio},
};

pub(super) fn spawn(python: &str, script: &Path, args: &[&str]) -> Result<Child> {
    let mut command = Command::new(python);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        command.creation_flags(0x08000000); // CREATE_NO_WINDOW
    }
    command
        .arg("-B")
        .arg(script)
        .args(args)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .spawn()
        .map_err(|e| format!("Cannot launch '{python}' for {}: {e}", script.display()))
}

pub(super) fn stop(child: &mut Child) {
    let _ = child.kill();
    let _ = child.wait();
}
