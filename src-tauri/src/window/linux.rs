use std::time::Duration;

use gtk::{
    gdk::{ModifierType, keys::constants as keys},
    gio::{self, BusType, DBusCallFlags},
    glib::{self, MainContext, Propagation, Variant},
    prelude::*,
};
use ksni::{Handle, MenuItem, Tray, TrayMethods, menu::StandardItem};
use tauri::{AppHandle, Manager, Window};

/// For an answer from another program, in milliseconds.
const PATIENCE: i32 = 1000;
const TIME_TO_SAVE: Duration = Duration::from_millis(500);
/// In front of the token that a second start passes on.
#[cfg(not(feature = "measure"))]
const TOKEN: &str = "--activation-token=";

/// Hides the window if the icon can bring it back. Nothing on the screen could do that without a tray,
/// so Fettle quits there.
pub fn close(window: &Window) {
    let window = window.clone();
    // The answer must not hold up the window.
    MainContext::default().spawn_local(async move {
        let has_icon = window.try_state::<Handle<Icon>>().is_some();
        if has_icon && has_tray().await {
            let _ = window.hide();
        } else {
            quit(window.app_handle());
        }
    });
}

/// The page saves unfinished texts when its window disappears, and gets a moment for that. Fettle does
/// not wait for an answer, because a page that hangs must not keep it from quitting.
fn quit(app: &AppHandle) {
    let window = app.get_webview_window("main").expect("it always exists");
    let _ = window.hide();
    glib::timeout_add_once(TIME_TO_SAVE, move || {
        // Otherwise, the user has started Fettle again in the meantime.
        if !window.is_visible().unwrap_or_default() {
            window.app_handle().exit(0);
        }
    });
}

/// GNOME has none without an extension, which can also come and go while Fettle is running.
async fn has_tray() -> bool {
    const WATCHER: &str = "org.kde.StatusNotifierWatcher";
    let Ok(bus) = gio::bus_get_future(BusType::Session).await else {
        return false;
    };
    let property = (WATCHER, "IsStatusNotifierHostRegistered").to_variant();
    let answer = bus
        .call_future(
            Some(WATCHER),
            "/StatusNotifierWatcher",
            "org.freedesktop.DBus.Properties",
            "Get",
            Some(&property),
            None,
            DBusCallFlags::NO_AUTO_START,
            PATIENCE,
        )
        .await;
    let value = answer.ok().and_then(|answer| answer.get::<(Variant,)>());
    value.and_then(|(value,)| value.get()) == Some(true)
}

pub fn show(app: &AppHandle) {
    show_with(app, None);
}

/// The user has started Fettle again, with these arguments.
#[cfg(not(feature = "measure"))]
pub fn show_again(app: &AppHandle, arguments: &[String]) {
    let mut arguments = arguments.iter();
    let token = arguments.find_map(|argument| argument.strip_prefix(TOKEN));
    show_with(app, token.map(str::to_owned));
}

/// The desktop only lets a window come to the front when the user has just asked for it. On Wayland,
/// the token says so, and on X11, the time.
fn show_with(app: &AppHandle, token: Option<String>) {
    let Some(window) = app.get_webview_window("main") else {
        return;
    };
    let _ = app.run_on_main_thread(move || {
        let Ok(window) = window.gtk_window() else {
            return;
        };
        // At the first start, the page in it is still hidden as well.
        if let Some(page) = window.child() {
            page.show_all();
        }
        // The clock of X11, unless the screen belongs to another computer.
        let now = glib::monotonic_time() / 1000;
        // In this form, GTK also uses the time for a window that was closed.
        let time = || format!("_TIME{now}");
        let is_x11 = window.display().backend().is_x11();
        if let Some(token) = token.or_else(|| is_x11.then(time)) {
            window.set_startup_id(&token);
        }
        window.present_with_time(now as u32);
    });
}

/// Gives the token of a second start to the Fettle that is already running, and returns whether there
/// is one. The plugin that makes sure of a single Fettle only passes on the arguments.
#[cfg(not(feature = "measure"))]
pub fn hand_over(bus_name: &str) -> bool {
    // GTK removes both when it starts.
    let token = ["XDG_ACTIVATION_TOKEN", "DESKTOP_STARTUP_ID"]
        .into_iter()
        .find_map(|name| std::env::var(name).ok().filter(|token| !token.is_empty()));
    let Some(token) = token else {
        return false;
    };
    let Ok(bus) = gio::bus_get_sync(BusType::Session, gio::Cancellable::NONE) else {
        return false;
    };
    let name = format!("{bus_name}.SingleInstance");
    let path = format!("/{}", name.replace('.', "/").replace('-', "_"));
    let arguments = vec![format!("{TOKEN}{token}")];
    let answer = bus.call_sync(
        Some(&name),
        &path,
        "org.SingleInstance.DBus",
        "ExecuteCallback",
        Some(&(arguments, "").to_variant()),
        None,
        DBusCallFlags::NO_AUTO_START,
        PATIENCE,
        gio::Cancellable::NONE,
    );
    answer.is_ok()
}

pub fn listen(app: &AppHandle) -> tauri::Result<()> {
    add_icon(app.clone());
    quit_with_keys(app.clone())
}

/// A desktop can have a tray that the user does not see, and then nothing else quits Fettle.
fn quit_with_keys(app: AppHandle) -> tauri::Result<()> {
    let window = app.get_webview_window("main").expect("it always exists");
    window
        .gtk_window()?
        .connect_key_press_event(move |_, event| {
            let modifiers = event.state() & gtk::accelerator_get_default_mod_mask();
            if modifiers == ModifierType::CONTROL_MASK && event.keyval().to_lower() == keys::q {
                quit(&app);
                return Propagation::Stop;
            }
            Propagation::Proceed
        });
    Ok(())
}

/// Adds the icon that brings a closed window back.
fn add_icon(app: AppHandle) {
    tauri::async_runtime::spawn(async move {
        // The tray can also appear later. Without D-Bus, there is never one.
        let icon = Icon(app.clone()).assume_sni_available(true).spawn().await;
        if let Ok(icon) = icon {
            app.manage(icon);
        }
    });
}

struct Icon(AppHandle);

impl Icon {
    fn open(&mut self) {
        show_with(&self.0, ksni::current_xdg_activation_token());
    }

    fn quit(&mut self) {
        quit(&self.0);
    }
}

impl Tray for Icon {
    fn id(&self) -> String {
        "fettle".into()
    }

    fn title(&self) -> String {
        "Fettle".into()
    }

    fn icon_pixmap(&self) -> Vec<ksni::Icon> {
        let icon = self.0.default_window_icon().expect("the app has an icon");
        let mut data = icon.rgba().to_vec();
        for pixel in data.as_chunks_mut::<4>().0 {
            // The tray expects ARGB.
            pixel.rotate_right(1);
        }
        vec![ksni::Icon {
            width: icon.width() as i32,
            height: icon.height() as i32,
            data,
        }]
    }

    fn activate(&mut self, _x: i32, _y: i32) {
        self.open();
    }

    fn menu(&self) -> Vec<MenuItem<Self>> {
        let item = |label: &str, action: fn(&mut Self)| {
            let item = StandardItem {
                label: label.into(),
                activate: Box::new(action),
                ..Default::default()
            };
            item.into()
        };
        vec![
            item("Open Fettle", Self::open),
            item("Quit Fettle", Self::quit),
        ]
    }
}
