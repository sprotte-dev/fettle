pub use std::fs::rename as replace;
use std::{
    io,
    path::Path,
    process::Command,
    time::{SystemTime, UNIX_EPOCH},
};

use rustix::{
    io::Errno,
    process::{Pid, test_kill_process},
};

/// What macOS checks before it opens a file from the internet.
const QUARANTINE: &str = "com.apple.quarantine";

/// Also true when it cannot be found out.
pub fn is_running(pid: u32) -> bool {
    let pid = pid.try_into().ok().and_then(Pid::from_raw);
    // Signal zero only checks for the process.
    pid.is_none_or(|pid| test_kill_process(pid) != Err(Errno::SRCH))
}

/// Marks a file as downloaded. macOS then checks it before it runs, and asks the user.
pub fn quarantine(path: &Path) -> io::Result<()> {
    let now = SystemTime::now().duration_since(UNIX_EPOCH);
    let seconds = now.unwrap_or_default().as_secs();
    let status = Command::new("/usr/bin/xattr")
        .args(["-w", QUARANTINE, &format!("0081;{seconds:x};Fettle;")])
        .arg(path)
        .status()?;
    if status.success() {
        Ok(())
    } else {
        Err(io::Error::other("macOS could not mark it as downloaded"))
    }
}

#[cfg(test)]
pub fn is_quarantined(path: &Path) -> bool {
    let list = Command::new("/usr/bin/xattr").arg(path).output().unwrap();
    String::from_utf8(list.stdout).unwrap().contains(QUARANTINE)
}

/// One that runs for longer than the test.
#[cfg(test)]
pub fn other_process() -> u32 {
    let parent = rustix::process::getppid().unwrap();
    parent.as_raw_nonzero().get().try_into().unwrap()
}
