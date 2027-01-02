//! Opens Fettle when the user logs in to the computer, if they want that. Its window stays closed
//! then, so that only its notifications show up.

use serde::Serialize;
use tauri::AppHandle;

#[cfg_attr(target_os = "macos", path = "autostart/mac.rs")]
#[cfg_attr(windows, path = "autostart/windows.rs")]
#[cfg_attr(target_os = "linux", path = "autostart/linux.rs")]
mod system;

pub use system::was_used;

#[derive(Clone, Copy, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
#[cfg_attr(target_os = "linux", expect(dead_code, reason = "not there yet"))]
pub enum Autostart {
    On,
    Off,
    /// The user has turned it off in the settings of the system. Only those can turn it on again.
    Blocked,
}

/// `None` for a Fettle that is not installed, such as a version in development.
#[tauri::command(async)]
pub fn read_autostart(app: AppHandle) -> Result<Option<Autostart>, String> {
    system::read(&app)
}

/// Returns what it is afterwards.
#[tauri::command(async)]
pub fn set_autostart(app: AppHandle, is_on: bool) -> Result<Option<Autostart>, String> {
    let result = system::set(&app, is_on);
    let state = system::read(&app)?;
    // The window explains this one itself.
    if state != Some(Autostart::Blocked) {
        result?;
    }
    Ok(state)
}
