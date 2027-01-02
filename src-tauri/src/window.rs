//! Closing the window only hides it. Fettle keeps running in the Dock or, on Windows, in the
//! notification area of the taskbar, so that notifications still arrive, until the user quits it. On
//! Linux, that needs a desktop with a tray.

#[cfg(not(target_os = "linux"))]
use tauri::{AppHandle, Manager};

#[cfg_attr(target_os = "macos", path = "window/mac.rs")]
#[cfg_attr(windows, path = "window/windows.rs")]
#[cfg_attr(target_os = "linux", path = "window/linux.rs")]
mod system;

#[cfg(target_os = "linux")]
pub use system::show;
#[cfg(windows)]
pub use system::{TRAY, is_in_front};
pub use system::{close, listen};
#[cfg(all(target_os = "linux", not(feature = "measure")))]
pub use system::{hand_over, show_again};

#[cfg(not(target_os = "linux"))]
pub fn show(app: &AppHandle) {
    #[cfg(target_os = "macos")]
    system::stay_open(app);
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.unminimize();
        let _ = window.show();
        let _ = window.set_focus();
    }
}

/// The user has started Fettle again, with these arguments.
#[cfg(all(windows, not(feature = "measure")))]
pub fn show_again(app: &AppHandle, _arguments: &[String]) {
    show(app);
}
