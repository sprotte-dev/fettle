#[cfg(debug_assertions)]
use fettle_core::demo;
use fettle_core::{
    fields::FieldChoice,
    issue::Issue,
    list::{IssueList, KnownStatus, ListId, ListState, ProjectChoice},
    sync::lookup::{self, LookupError},
};
use serde_json::Value;
use tauri::{AppHandle, State};

use crate::{LocalStore, is_demo, sync};

#[tauri::command(async)]
pub fn search_issues(store: State<LocalStore>, query: &str) -> Result<Vec<Issue>, String> {
    store.with(|store| store.search(query))
}

#[tauri::command(async)]
pub fn read_list(store: State<LocalStore>, list: ListId) -> Result<IssueList, String> {
    store.with(|store| store.list(&list))
}

#[tauri::command(async)]
pub fn list_states(store: State<LocalStore>) -> Result<Vec<(ListId, ListState)>, String> {
    store.with(|store| store.list_states())
}

#[tauri::command(async)]
pub fn list_statuses(store: State<LocalStore>) -> Result<Vec<KnownStatus>, String> {
    store.with(|store| store.statuses())
}

/// `None` when the user has never chosen one.
#[tauri::command(async)]
pub fn read_status_order(store: State<LocalStore>) -> Result<Option<Value>, String> {
    store.with(|store| store.status_order())
}

#[tauri::command(async)]
pub fn save_status_order(
    store: State<LocalStore>,
    account: &str,
    order: Value,
) -> Result<(), String> {
    store.with(|store| store.save_status_order(account, &order))
}

/// Tells the sync which lists the user is looking at.
#[tauri::command(async)]
pub fn show_lists(background: State<sync::Background>, lists: Vec<ListId>) {
    background.lists_shown(lists);
}

#[tauri::command(async)]
pub fn list_projects(store: State<LocalStore>) -> Result<Vec<ProjectChoice>, String> {
    store.with(|store| store.projects())
}

#[tauri::command(async)]
pub fn choose_project(
    app: AppHandle,
    store: State<LocalStore>,
    background: State<sync::Background>,
    id: &str,
    is_chosen: bool,
) -> Result<(), String> {
    let changed = store.with(|store| store.choose_project(id, is_chosen))?;
    sync::notify(&app, changed);
    background.lists_chosen();
    Ok(())
}

/// Every field of the site that lists can show.
#[tauri::command(async)]
pub fn list_fields(store: State<LocalStore>) -> Result<Vec<FieldChoice>, String> {
    store.with(|store| store.list_fields())
}

/// Whether people can watch the issues of the site.
#[tauri::command(async)]
pub fn has_watching(store: State<LocalStore>) -> Result<bool, String> {
    store.with(|store| store.has_watching())
}

#[tauri::command(async)]
pub fn choose_field(
    app: AppHandle,
    store: State<LocalStore>,
    background: State<sync::Background>,
    id: &str,
    is_chosen: bool,
) -> Result<(), String> {
    let changed = store.with(|store| {
        #[cfg(debug_assertions)]
        if is_demo() {
            return demo::choose_field(store, id, is_chosen);
        }
        store.choose_field(id, is_chosen)
    })?;
    sync::notify(&app, changed);
    background.lists_chosen();
    Ok(())
}

#[tauri::command]
pub async fn find_in_jira(
    store: State<'_, LocalStore>,
    background: State<'_, sync::Background>,
    query: String,
    project_id: Option<String>,
) -> Result<Vec<Issue>, String> {
    if is_demo() {
        return store.with(|store| store.search(&query));
    }
    let login = background.login()?;
    let found = login.find(&query, project_id.as_deref()).await;
    let found = found.map_err(|error| error.to_string())?;
    store.with(|store| store.show_found_for(login.account(), found))
}

#[tauri::command]
pub async fn open_issue(
    app: AppHandle,
    store: State<'_, LocalStore>,
    background: State<'_, sync::Background>,
    key_or_link: String,
) -> Result<String, String> {
    let site = store.with(|store| store.sync_state())?;
    let site = site.map(|state| state.site).unwrap_or_default();
    let key = lookup::key_of(&key_or_link, &site).map_err(|error| error.to_string())?;
    if let Some(id) = store.with(|store| store.id_of_key(&key))? {
        return Ok(id);
    }
    if is_demo() {
        return Err(LookupError::NotFound(key).to_string());
    }
    let loaded = background.login()?.issue(&key).await;
    let loaded = loaded.map_err(|error| error.to_string())?;
    let (id, changed) = store.with(|store| loaded.save_as_opened(store))?;
    sync::notify(&app, changed);
    Ok(id)
}
