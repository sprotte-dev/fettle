use std::{
    ffi::OsString,
    fs::{self, FileTimes},
    io,
    os::windows::{
        fs::FileTimesExt,
        io::{FromRawHandle, OwnedHandle},
    },
    path::{Path, PathBuf},
    time::SystemTime,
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

/// Moves a file to a place where there can already be one, which Windows refuses if that is
/// read-only.
pub fn replace(file: &Path, place: &Path) -> io::Result<()> {
    match fs::remove_file(place) {
        Err(error) if error.kind() != io::ErrorKind::NotFound => return Err(error),
        _ => {}
    }
    fs::rename(file, place)?;
    // For a few seconds, a new file gets the creation time of the one that had its name before.
    // The file is complete without this. Another download may even have removed it to make space.
    let _ = fs::set_times(place, FileTimes::new().set_created(SystemTime::now()));
    Ok(())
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
