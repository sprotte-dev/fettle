//! Not there yet, so the settings do not offer it. Without notifications, it would be of no use.

use tauri::AppHandle;

use super::Autostart;

pub fn read(_app: &AppHandle) -> Result<Option<Autostart>, String> {
    Ok(None)
}

pub fn set(_app: &AppHandle, _is_on: bool) -> Result<(), String> {
    Err("Fettle cannot do this on Linux yet.".into())
}

pub fn was_used() -> bool {
    false
}
