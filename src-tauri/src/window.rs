//! Closing the window only hides it. Fettle keeps running in the Dock, so that notifications still
//! arrive, until the user quits it.

use std::{
    ptr::NonNull,
    sync::Mutex,
    time::{Duration, Instant},
};

use block2::RcBlock;
use objc2_foundation::{NSNotification, NSNotificationCenter, NSString};
use tauri::{AppHandle, Manager, Window};

/// Leaving full screen takes less than a second. After this time, it has failed.
const LONGEST_TRANSITION: Duration = Duration::from_secs(5);

/// Set while a closed window leaves full screen. It disappears after that.
#[derive(Default)]
struct Closing(Mutex<Option<Instant>>);

impl Closing {
    fn set(&self, since: Option<Instant>) {
        *self.0.lock().expect("nothing panics with it") = since;
    }

    fn is_active(&self) -> bool {
        let since = *self.0.lock().expect("nothing panics with it");
        since.is_some_and(|since| since.elapsed() < LONGEST_TRANSITION)
    }
}

pub fn close(window: &Window) {
    let closing = window.state::<Closing>();
    // Hiding it before it has left full screen would leave an empty black screen behind.
    if closing.is_active() {
        return;
    }
    if window.is_fullscreen().unwrap_or_default() {
        closing.set(Some(Instant::now()));
        let _ = window.set_fullscreen(false);
    } else {
        let _ = window.hide();
    }
}

pub fn show(app: &AppHandle) {
    app.state::<Closing>().set(None);
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.unminimize();
        let _ = window.show();
        let _ = window.set_focus();
    }
}

/// Finishes closing a window that was in full screen.
pub fn listen(app: &AppHandle) {
    app.manage(Closing::default());
    let app = app.clone();
    let left_full_screen = RcBlock::new(move |_: NonNull<NSNotification>| {
        let closing = app.state::<Closing>();
        if closing.is_active()
            && let Some(window) = app.get_webview_window("main")
        {
            let _ = window.hide();
        }
        closing.set(None);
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
