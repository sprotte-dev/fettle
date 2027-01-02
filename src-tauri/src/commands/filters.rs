use fettle_core::list::{FilterChoice, ListId, View};
use serde_json::Value;
use tauri::{AppHandle, State};

use crate::{LocalStore, is_demo, sync};

/// The favourites from Jira and the chosen filters.
#[tauri::command(async)]
pub fn list_filters(store: State<LocalStore>, account: &str) -> Result<Vec<FilterChoice>, String> {
    store.read(account, |store| store.filters())
}

/// Searches all filters in Jira that the user can see.
#[tauri::command]
pub async fn find_filters(
    store: State<'_, LocalStore>,
    background: State<'_, sync::Background>,
    account: String,
    query: String,
) -> Result<Vec<FilterChoice>, String> {
    if is_demo() {
        return Ok(Vec::new());
    }
    let found = background
        .login_for_account(&store, &account)?
        .find_filters(&query)
        .await;
    let found = found.map_err(|error| error.to_string())?;
    store.read(&account, |store| store.show_found_filters(found))
}

#[tauri::command(async)]
pub fn choose_filter(
    app: AppHandle,
    store: State<LocalStore>,
    background: State<sync::Background>,
    account: &str,
    id: &str,
    name: &str,
    is_chosen: bool,
) -> Result<(), String> {
    let changed = store.write(account, |store| store.choose_filter(id, name, is_chosen))?;
    sync::notify(&app, account, changed);
    background.lists_chosen();
    Ok(())
}

/// Fails when Jira cannot answer this JQL query, and says why.
#[tauri::command]
pub async fn check_query(
    store: State<'_, LocalStore>,
    background: State<'_, sync::Background>,
    account: String,
    jql: String,
) -> Result<(), String> {
    let list = ListId::Query(jql.clone());
    if is_demo() {
        let saved = store.read(&account, |store| store.list(&list))?;
        let error = "The demo has no Jira that could answer another query.";
        return saved.state.synced.map(|_| ()).ok_or(error.to_owned());
    }
    let checked = background
        .login_for_account(&store, &account)?
        .check_query(&jql)
        .await;
    checked.map_err(|error| error.to_string())?;
    // Whoever asks the same again wants to see what is new.
    if background.is_visible(&account, &list) {
        background.compare_lists();
    }
    Ok(())
}

/// The filters that are saved in Fettle.
#[tauri::command(async)]
pub fn list_views(store: State<LocalStore>, account: &str) -> Result<Vec<View>, String> {
    store.read(account, |store| store.views())
}

#[tauri::command(async)]
pub fn save_view(
    app: AppHandle,
    store: State<LocalStore>,
    account: &str,
    id: Option<i64>,
    name: &str,
    view: Value,
) -> Result<i64, String> {
    let (id, changed) = store.write(account, |store| store.save_view(id, name, &view))?;
    sync::notify(&app, account, changed);
    Ok(id)
}

#[tauri::command(async)]
pub fn delete_view(
    app: AppHandle,
    store: State<LocalStore>,
    account: &str,
    id: i64,
) -> Result<(), String> {
    let changed = store.write(account, |store| store.delete_view(id))?;
    sync::notify(&app, account, changed);
    Ok(())
}

/// `None` when the user has never had one.
#[tauri::command(async)]
pub fn read_dashboards(store: State<LocalStore>, account: &str) -> Result<Option<Value>, String> {
    store.read(account, |store| store.dashboards())
}

#[tauri::command(async)]
pub fn save_dashboards(
    store: State<LocalStore>,
    account: &str,
    dashboards: Value,
) -> Result<(), String> {
    store.own(account, |store, account| {
        store.save_dashboards(account, &dashboards)
    })
}
