use fettle_core::list::{FilterChoice, View};
use serde_json::Value;
use tauri::{AppHandle, State};

use crate::{LocalStore, is_demo, sync};

/// The favourites from Jira and the chosen filters.
#[tauri::command(async)]
pub fn list_filters(store: State<LocalStore>) -> Result<Vec<FilterChoice>, String> {
    store.with(|store| store.filters())
}

/// Searches all filters in Jira that the user can see.
#[tauri::command]
pub async fn find_filters(
    store: State<'_, LocalStore>,
    background: State<'_, sync::Background>,
    query: String,
) -> Result<Vec<FilterChoice>, String> {
    if is_demo() {
        return Ok(Vec::new());
    }
    let found = background.login()?.find_filters(&query).await;
    let found = found.map_err(|error| error.to_string())?;
    store.with(|store| store.show_found_filters(found))
}

#[tauri::command(async)]
pub fn choose_filter(
    app: AppHandle,
    store: State<LocalStore>,
    background: State<sync::Background>,
    id: &str,
    name: &str,
    is_chosen: bool,
) -> Result<(), String> {
    let changed = store.with(|store| store.choose_filter(id, name, is_chosen))?;
    sync::notify(&app, changed);
    background.lists_chosen();
    Ok(())
}

/// The filters that are saved in Fettle.
#[tauri::command(async)]
pub fn list_views(store: State<LocalStore>) -> Result<Vec<View>, String> {
    store.with(|store| store.views())
}

#[tauri::command(async)]
pub fn save_view(
    store: State<LocalStore>,
    id: Option<i64>,
    name: &str,
    view: Value,
) -> Result<i64, String> {
    store.with(|store| store.save_view(id, name, &view))
}

#[tauri::command(async)]
pub fn delete_view(store: State<LocalStore>, id: i64) -> Result<(), String> {
    store.with(|store| store.delete_view(id))
}

/// `None` when the user has never had one.
#[tauri::command(async)]
pub fn read_dashboards(store: State<LocalStore>) -> Result<Option<Value>, String> {
    store.with(|store| store.dashboards())
}

#[tauri::command(async)]
pub fn save_dashboards(
    store: State<LocalStore>,
    account: &str,
    dashboards: Value,
) -> Result<(), String> {
    store.with(|store| store.save_dashboards(account, &dashboards))
}
