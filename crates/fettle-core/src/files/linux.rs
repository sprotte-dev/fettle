pub use std::fs::rename as replace;
use std::{io, path::Path};

/// Also true when it cannot be found out.
pub fn is_running(pid: u32) -> bool {
    let processes = Path::new("/proc");
    !processes.join("self").exists() || processes.join(pid.to_string()).exists()
}

/// Linux has no mark for downloaded files that anything checks. They cannot run either way, because
/// new files are not executable.
pub fn quarantine(_path: &Path) -> io::Result<()> {
    Ok(())
}

/// What comes closest to it.
#[cfg(test)]
pub fn is_quarantined(path: &Path) -> bool {
    use std::os::unix::fs::PermissionsExt;
    path.metadata().unwrap().permissions().mode() & 0o111 == 0
}

/// One that runs for longer than the test.
#[cfg(test)]
pub fn other_process() -> u32 {
    std::os::unix::process::parent_id()
}
