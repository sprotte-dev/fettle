//! Closing the window only hides it. Fettle keeps running in the Dock, so that notifications still
//! arrive, until the user quits it.

use std::{
    ptr::NonNull,
    sync::atomic::{AtomicBool, Ordering},
};

use block2::RcBlock;
use objc2_foundation::{NSNotification, NSNotificationCenter, NSString};
use tauri::{AppHandle, Manager, Window};

/// Whether the window disappears as soon as it has left full screen.
#[derive(Default)]
pub struct IsClosing(AtomicBool);

pub fn close(window: &Window) {
    if window.is_fullscreen().unwrap_or_default() {
        // Hiding it now would leave an empty black screen behind.
        window.state::<IsClosing>().0.store(true, Ordering::Relaxed);
        let _ = window.set_fullscreen(false);
    } else {
        let _ = window.hide();
    }
}

pub fn show(app: &AppHandle) {
    app.state::<IsClosing>().0.store(false, Ordering::Relaxed);
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.unminimize();
        let _ = window.show();
        let _ = window.set_focus();
    }
}

/// Finishes closing a window that was in full screen.
pub fn listen(app: &AppHandle) {
    let app = app.clone();
    let left_full_screen = RcBlock::new(move |_: NonNull<NSNotification>| {
        let is_closing = app.state::<IsClosing>().0.swap(false, Ordering::Relaxed);
        if let Some(window) = app.get_webview_window("main").filter(|_| is_closing) {
            let _ = window.hide();
        }
    });
    let name = NSString::from_str("NSWindowDidExitFullScreenNotification");
    // SAFETY: The block takes what the center gives it, and everything in it can be used from any
    // thread. The center keeps the block for as long as the app runs.
    unsafe {
        NSNotificationCenter::defaultCenter().addObserverForName_object_queue_usingBlock(
            Some(&name),
            None,
            None,
            &left_full_screen,
        );
    }
}
