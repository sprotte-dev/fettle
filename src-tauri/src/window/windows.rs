use std::sync::LazyLock;

use tauri::{
    AppHandle, Manager, Window,
    menu::{Menu, MenuItem},
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
};
use windows::{
    Win32::{
        Foundation::{HWND, LPARAM, LRESULT, WPARAM},
        UI::{
            Shell::{DefSubclassProc, SetWindowSubclass},
            WindowsAndMessaging::{GetForegroundWindow, RegisterWindowMessageW},
        },
    },
    core::w,
};

use crate::notifications;

/// Of the icon in the notification area.
pub const TRAY: &str = "main";
const OPEN: &str = "open";
const QUIT: &str = "quit";

pub fn close(window: &Window) {
    let _ = window.hide();
}

/// `is_focused` of the window is false while the page in it has the focus.
pub fn is_in_front(app: &AppHandle) -> bool {
    let window = app.get_webview_window("main");
    // SAFETY: It only reads which window is in front.
    let front = unsafe { GetForegroundWindow() };
    window.is_some_and(|window| window.hwnd().is_ok_and(|window| window == front))
}

pub fn listen(app: &AppHandle) -> tauri::Result<()> {
    add_tray_icon(app)?;
    watch_taskbar(app)
}

/// Adds the icon that brings a closed window back.
fn add_tray_icon(app: &AppHandle) -> tauri::Result<()> {
    let open = MenuItem::with_id(app, OPEN, "Open Fettle", true, None::<&str>)?;
    let quit = MenuItem::with_id(app, QUIT, "Quit Fettle", true, None::<&str>)?;
    let icon = app.default_window_icon().expect("the app has an icon");
    TrayIconBuilder::with_id(TRAY)
        .icon(icon.clone())
        .tooltip("Fettle")
        .menu(&Menu::with_items(app, &[&open, &quit])?)
        .show_menu_on_left_click(false)
        .on_menu_event(|app, event| match event.id().as_ref() {
            OPEN => super::show(app),
            QUIT => app.exit(0),
            _ => {}
        })
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click {
                button: MouseButton::Left,
                button_state: MouseButtonState::Up,
                ..
            } = event
            {
                super::show(tray.app_handle());
            }
        })
        .build(app)?;
    Ok(())
}

/// The button on the taskbar is new, without its number, whenever a closed window returns and after
/// the taskbar itself has started again.
fn watch_taskbar(app: &AppHandle) -> tauri::Result<()> {
    let window = app.get_webview_window("main").expect("it always exists");
    let app: *const AppHandle = Box::leak(Box::new(app.clone()));
    // SAFETY: This is the thread of the window, and the app handle stays forever.
    let _ = unsafe { SetWindowSubclass(window.hwnd()?, Some(on_message), 1, app as usize) };
    Ok(())
}

unsafe extern "system" fn on_message(
    window: HWND,
    message: u32,
    wide: WPARAM,
    long: LPARAM,
    _id: usize,
    app: usize,
) -> LRESULT {
    static BUTTON_CREATED: LazyLock<u32> = LazyLock::new(|| {
        // SAFETY: The name is a constant.
        unsafe { RegisterWindowMessageW(w!("TaskbarButtonCreated")) }
    });
    if message == *BUTTON_CREATED {
        // SAFETY: `watch_taskbar` passes this handle and never frees it.
        notifications::update_badge_soon(unsafe { &*(app as *const AppHandle) });
    }
    // SAFETY: Windows has called this function with exactly these values.
    unsafe { DefSubclassProc(window, message, wide, long) }
}
