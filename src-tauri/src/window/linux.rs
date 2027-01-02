use tauri::{AppHandle, Manager, Window};

/// Nothing on the screen would bring a hidden window back yet, and there are no notifications that
/// Fettle would have to keep running for.
pub fn close(window: &Window) {
    window.app_handle().exit(0);
}

pub fn listen(_app: &AppHandle) -> tauri::Result<()> {
    Ok(())
}
