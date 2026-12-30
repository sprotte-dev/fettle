use std::{
    ffi::OsString,
    fs, io,
    os::windows::io::{FromRawHandle, OwnedHandle},
    path::{Path, PathBuf},
};

use windows_sys::Win32::{
    Foundation::{ERROR_INVALID_PARAMETER, WAIT_OBJECT_0},
    System::Threading::{OpenProcess, PROCESS_SYNCHRONIZE, WaitForSingleObject},
};

/// Also true when it cannot be found out.
pub fn is_running(pid: u32) -> bool {
    // SAFETY: It takes no pointers.
    let process = unsafe { OpenProcess(PROCESS_SYNCHRONIZE, 0, pid) };
    if process.is_null() {
        // Everything else means that there is one, but not for this user.
        return io::Error::last_os_error().raw_os_error() != Some(ERROR_INVALID_PARAMETER as i32);
    }
    // SAFETY: The handle is new and valid, and nothing else closes it.
    let _closed_later = unsafe { OwnedHandle::from_raw_handle(process) };
    // A process that has ended stays known for as long as another program has a handle to it.
    // SAFETY: The handle is still open.
    unsafe { WaitForSingleObject(process, 0) != WAIT_OBJECT_0 }
}

/// Windows keeps this next to the content, as part of the file.
fn origin_of(path: &Path) -> PathBuf {
    let mut origin = OsString::from(path);
    origin.push(":Zone.Identifier");
    origin.into()
}

/// Marks a file as downloaded. Windows then warns before it runs, and Office opens it protected.
pub fn quarantine(path: &Path) -> io::Result<()> {
    fs::write(origin_of(path), "[ZoneTransfer]\r\nZoneId=3\r\n")
}

#[cfg(test)]
pub fn is_quarantined(path: &Path) -> bool {
    fs::read_to_string(origin_of(path)).is_ok_and(|origin| origin.contains("ZoneId=3"))
}

/// The one of Windows itself, which always runs.
#[cfg(test)]
pub fn other_process() -> u32 {
    4
}
