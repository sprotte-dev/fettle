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
pub fn search_issues(
    store: State<LocalStore>,
    account: &str,
    query: &str,
) -> Result<Vec<Issue>, String> {
    store.read(account, |store| store.search(query))
}

#[tauri::command(async)]
pub fn read_list(
    store: State<LocalStore>,
    account: &str,
    list: ListId,
) -> Result<IssueList, String> {
    store.read(account, |store| store.list(&list))
}

#[tauri::command(async)]
pub fn list_states(
    store: State<LocalStore>,
    account: &str,
) -> Result<Vec<(ListId, ListState)>, String> {
    store.read(account, |store| store.list_states())
}

#[tauri::command(async)]
pub fn list_statuses(store: State<LocalStore>, account: &str) -> Result<Vec<KnownStatus>, String> {
    store.read(account, |store| store.statuses())
}

/// `None` when the user has never chosen one.
#[tauri::command(async)]
pub fn read_status_order(store: State<LocalStore>, account: &str) -> Result<Option<Value>, String> {
    store.read(account, |store| store.status_order())
}

#[tauri::command(async)]
pub fn save_status_order(
    store: State<LocalStore>,
    account: &str,
    order: Value,
) -> Result<(), String> {
    store.own(account, |store, account| {
        store.save_status_order(account, &order)
    })
}

/// Tells the sync which lists the user is looking at.
#[tauri::command(async)]
pub fn show_lists(
    store: State<LocalStore>,
    background: State<sync::Background>,
    account: String,
    lists: Vec<ListId>,
) {
    // A call from before a switch can come after the first one from the new window. It must not
    // change anything, and the window has no use for the reason.
    let _ = store.read(&account, |_| {
        background.lists_shown(account.clone(), lists);
        Ok(())
    });
}

#[tauri::command(async)]
pub fn list_projects(
    store: State<LocalStore>,
    account: &str,
) -> Result<Vec<ProjectChoice>, String> {
    store.read(account, |store| store.projects())
}

#[tauri::command(async)]
pub fn choose_project(
    app: AppHandle,
    store: State<LocalStore>,
    background: State<sync::Background>,
    account: &str,
    id: &str,
    is_chosen: bool,
) -> Result<(), String> {
    let changed = store.write(account, |store| store.choose_project(id, is_chosen))?;
    sync::notify(&app, account, changed);
    background.lists_chosen();
    Ok(())
}

/// Every field of the site that lists can show.
#[tauri::command(async)]
pub fn list_fields(store: State<LocalStore>, account: &str) -> Result<Vec<FieldChoice>, String> {
    store.read(account, |store| store.list_fields())
}

/// Whether people can watch the issues of the site.
#[tauri::command(async)]
pub fn has_watching(store: State<LocalStore>, account: &str) -> Result<bool, String> {
    store.read(account, |store| store.has_watching())
}

#[tauri::command(async)]
pub fn choose_field(
    app: AppHandle,
    store: State<LocalStore>,
    background: State<sync::Background>,
    account: &str,
    id: &str,
    is_chosen: bool,
) -> Result<(), String> {
    let changed = store.write(account, |store| {
        #[cfg(debug_assertions)]
        if is_demo() {
            return demo::choose_field(store, id, is_chosen);
        }
        store.choose_field(id, is_chosen)
    })?;
    sync::notify(&app, account, changed);
    background.lists_chosen();
    Ok(())
}

#[tauri::command]
pub async fn find_in_jira(
    store: State<'_, LocalStore>,
    background: State<'_, sync::Background>,
    account: String,
    query: String,
    project_id: Option<String>,
) -> Result<Vec<Issue>, String> {
    if is_demo() {
        return store.read(&account, |store| store.search(&query));
    }
    let login = background.login_for_account(&store, &account)?;
    let found = login.find(&query, project_id.as_deref()).await;
    let found = found.map_err(|error| error.to_string())?;
    store.write(&account, |store| {
        store.show_found_for(login.account(), found)
    })
}

#[tauri::command]
pub async fn open_issue(
    app: AppHandle,
    store: State<'_, LocalStore>,
    background: State<'_, sync::Background>,
    account: String,
    key_or_link: String,
) -> Result<String, String> {
    let state = store.read(&account, |store| store.sync_state())?;
    let site = state.map(|state| state.site).unwrap_or_default();
    let key = lookup::key_of(&key_or_link, &site).map_err(|error| error.to_string())?;
    if let Some(id) = store.read(&account, |store| store.id_of_key(&key))? {
        return Ok(id);
    }
    if is_demo() {
        return Err(LookupError::NotFound(key).to_string());
    }
    let loaded = background
        .login_for_account(&store, &account)?
        .issue(&key)
        .await;
    let loaded = loaded.map_err(|error| error.to_string())?;
    let (id, changed) = store.write(&account, |store| loaded.save_as_opened(store))?;
    sync::notify(&app, &account, changed);
    Ok(id)
}
