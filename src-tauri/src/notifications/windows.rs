use std::{
    collections::HashMap,
    fs,
    hash::{DefaultHasher, Hash, Hasher},
    sync::{LazyLock, Mutex},
};

use fettle_core::app;
use tauri::{AppHandle, Manager, image::Image, include_image};
use windows::{
    Data::Xml::Dom::XmlDocument,
    Foundation::TypedEventHandler,
    UI::Notifications::{ToastNotification, ToastNotificationManager},
    core::{HSTRING, h},
};

use super::{Click, Notification, open};
use crate::window::{self, TRAY};

/// Windows drops a notification with more than 5 kB and shows only a few lines anyway.
const LONGEST_TEXT: usize = 200;

/// Windows only removes a single notification by its tag and its group.
const GROUP: &HSTRING = h!("events");

/// Whom Windows shows as the sender. A package has its own ID, which ends with the one of the
/// application in `src-tauri/msix/AppxManifest.xml`.
static APP_ID: LazyLock<HSTRING> = LazyLock::new(|| {
    app::package_family().map_or(app::ID.into(), |family| format!("{family}!Fettle").into())
});

/// The numbers 1 to 9 and "9+".
const BADGES: [Image; 10] = [
    include_image!("icons/badges/1.png"),
    include_image!("icons/badges/2.png"),
    include_image!("icons/badges/3.png"),
    include_image!("icons/badges/4.png"),
    include_image!("icons/badges/5.png"),
    include_image!("icons/badges/6.png"),
    include_image!("icons/badges/7.png"),
    include_image!("icons/badges/8.png"),
    include_image!("icons/badges/9.png"),
    include_image!("icons/badges/9-plus.png"),
];

/// The icon next to the clock without and with these numbers.
const TRAY_ICONS: [Image; 11] = [
    include_image!("icons/32x32.png"),
    include_image!("icons/tray/1.png"),
    include_image!("icons/tray/2.png"),
    include_image!("icons/tray/3.png"),
    include_image!("icons/tray/4.png"),
    include_image!("icons/tray/5.png"),
    include_image!("icons/tray/6.png"),
    include_image!("icons/tray/7.png"),
    include_image!("icons/tray/8.png"),
    include_image!("icons/tray/9.png"),
    include_image!("icons/tray/9-plus.png"),
];

/// What Windows shows, by tag. A click only arrives for as long as they are kept.
static SHOWN: LazyLock<Mutex<HashMap<String, ToastNotification>>> = LazyLock::new(Mutex::default);

pub fn show(app: &AppHandle, account: &str, notifications: Vec<Notification>) {
    if window::is_in_front(app) {
        return;
    }
    for notification in notifications {
        // The user can have turned them off. The inbox has everything they would say.
        let _ = show_one(app, account, notification);
    }
}

fn show_one(
    app: &AppHandle,
    account: &str,
    notification: Notification,
) -> windows::core::Result<()> {
    let tag = tag(account, &notification.id);
    let texts = [notification.title, notification.subtitle, notification.text];
    let toast = ToastNotification::CreateToastNotification(&content(&texts)?)?;
    toast.SetTag(&HSTRING::from(&tag))?;
    toast.SetGroup(GROUP)?;
    let click = Click {
        account: account.to_owned(),
        issue_id: notification.issue_id,
        comment_id: notification.comment_id,
    };
    let app = app.clone();
    toast.Activated(&TypedEventHandler::new(move |_, _| {
        open(&app, click.clone());
        Ok(())
    }))?;
    ToastNotificationManager::CreateToastNotifierWithId(&APP_ID)?.Show(&toast)?;
    let mut shown = SHOWN.lock().expect("nothing panics with it");
    shown.insert(tag, toast);
    Ok(())
}

/// One line for every text that is not empty.
fn content(texts: &[String]) -> windows::core::Result<XmlDocument> {
    let content = XmlDocument::new()?;
    content.LoadXml(h!(
        r#"<toast><visual><binding template="ToastGeneric"/></visual></toast>"#
    ))?;
    let binding = content.SelectSingleNode(h!("//binding"))?;
    for text in texts.iter().filter(|text| !text.is_empty()) {
        let line = content.CreateElement(h!("text"))?;
        // XML has no way to write control characters.
        let text: String = text
            .chars()
            .map(|letter| if letter.is_control() { ' ' } else { letter })
            .take(LONGEST_TEXT)
            .collect();
        line.SetInnerText(&HSTRING::from(text))?;
        binding.AppendChild(&line)?;
    }
    Ok(content)
}

/// Windows allows 64 characters, and an account can have more.
fn tag(account: &str, id: &str) -> String {
    let mut hasher = DefaultHasher::new();
    (account, id).hash(&mut hasher);
    format!("{:x}", hasher.finish())
}

/// The user has read these events in Fettle.
pub fn remove(account: &str, event_ids: &[String]) {
    let mut shown = SHOWN.lock().expect("nothing panics with it");
    for id in event_ids {
        let tag = tag(account, id);
        if shown.remove(&tag).is_some()
            && let Ok(history) = ToastNotificationManager::History()
        {
            let _ = history.RemoveGroupedTagWithId(&HSTRING::from(tag), GROUP, &APP_ID);
        }
    }
}

/// They belong to an account that the user has left, or to a Fettle that has ended.
pub fn remove_all() {
    SHOWN.lock().expect("nothing panics with it").clear();
    if let Ok(history) = ToastNotificationManager::History() {
        let _ = history.ClearWithId(&APP_ID);
    }
}

/// On the button in the taskbar, and on the icon next to the clock, which stays when the window is
/// closed.
pub fn set_badge(app: &AppHandle, count: i64) {
    let badge = usize::try_from(count).unwrap_or_default().min(BADGES.len());
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.set_overlay_icon(badge.checked_sub(1).map(|index| BADGES[index].clone()));
    }
    if let Some(tray) = app.tray_by_id(TRAY) {
        let _ = tray.set_icon(Some(TRAY_ICONS[badge].clone()));
        let _ = tray.set_tooltip(Some(match count {
            0 => "Fettle".into(),
            _ => format!("Fettle: {count} unread"),
        }));
    }
}

pub fn listen(app: &AppHandle) {
    let app = app.clone();
    // Must not hold up the window. The first notification needs an answer from Jira and comes later.
    tauri::async_runtime::spawn_blocking(move || {
        // Without a name, Windows shows none at all.
        let _ = register(&app);
        // Of a Fettle that has crashed.
        remove_all();
    });
}

/// Tells Windows the name and the picture for the notifications of this app.
fn register(app: &AppHandle) -> Result<(), Box<dyn std::error::Error>> {
    // It takes them from the package.
    if app::package_family().is_some() {
        return Ok(());
    }
    let icon = app::database().with_file_name("icon.png");
    fs::create_dir_all(app::database().parent().expect("it is in a folder"))?;
    fs::write(&icon, include_bytes!("../../icons/128x128.png"))?;
    let key = format!(r"Software\Classes\AppUserModelId\{}", app::ID);
    let key = windows_registry::CURRENT_USER.create(key)?;
    key.set_string("DisplayName", &app.package_info().name)?;
    key.set_string("IconUri", icon.to_string_lossy())?;
    Ok(())
}
