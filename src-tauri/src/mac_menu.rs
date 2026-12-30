use tauri::{
    AppHandle, Builder, Emitter, Wry,
    menu::{Menu, MenuItem, PredefinedMenuItem},
};

use crate::window;

const SETTINGS: &str = "settings";

/// The usual menu of a Mac app, with the settings where every app has them.
pub fn add(builder: Builder<Wry>) -> Builder<Wry> {
    builder.menu(menu).on_menu_event(|app, event| {
        if event.id() == SETTINGS {
            window::show(app);
            app.emit(SETTINGS, ()).expect("the event is valid JSON");
        }
    })
}

fn menu(app: &AppHandle) -> tauri::Result<Menu<Wry>> {
    let menu = Menu::default(app)?;
    if let Some(app_menu) = menu.items()?.first().and_then(|item| item.as_submenu()) {
        let settings = MenuItem::with_id(app, SETTINGS, "Settings…", true, Some("CmdOrCtrl+,"))?;
        app_menu.insert_items(&[&settings, &PredefinedMenuItem::separator(app)?], 2)?;
    }
    Ok(menu)
}
