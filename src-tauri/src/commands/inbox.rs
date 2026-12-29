use fettle_core::inbox::InboxItem;
use tauri::{AppHandle, State};

use crate::{LocalStore, notifications, sync};

#[tauri::command(async)]
pub fn read_inbox(store: State<LocalStore>) -> Result<Vec<InboxItem>, String> {
    store.with(|store| store.inbox())
}

#[tauri::command(async)]
pub fn mark_events(
    app: AppHandle,
    store: State<LocalStore>,
    ids: Vec<String>,
    is_read: bool,
) -> Result<(), String> {
    let changed = store.with(|store| store.mark_events(&ids, is_read))?;
    if is_read {
        notifications::remove(&ids);
    }
    sync::notify(&app, changed);
    Ok(())
}
