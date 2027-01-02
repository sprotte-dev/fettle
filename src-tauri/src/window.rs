//! Closing the window only hides it. Fettle keeps running in the Dock or, on Windows, in the
//! notification area of the taskbar, so that notifications still arrive, until the user quits it. On
//! Linux, closing the window still quits Fettle.

use tauri::{AppHandle, Manager};

#[cfg_attr(target_os = "macos", path = "window/mac.rs")]
#[cfg_attr(windows, path = "window/windows.rs")]
#[cfg_attr(target_os = "linux", path = "window/linux.rs")]
mod system;

#[cfg(windows)]
pub use system::{TRAY, is_in_front};
pub use system::{close, listen};

pub fn show(app: &AppHandle) {
    #[cfg(target_os = "macos")]
    system::stay_open(app);
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.unminimize();
        let _ = window.show();
        let _ = window.set_focus();
    }
}
