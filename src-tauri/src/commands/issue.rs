use fettle_core::{
    change::{Changes, Draft, DraftField, Edit},
    issue::{Issue, IssueDetails, Person, Priority},
};
use tauri::{AppHandle, State};

use crate::{LocalStore, is_demo, sync};

#[tauri::command(async)]
pub fn read_issue(store: State<LocalStore>, id: &str) -> Result<Option<IssueDetails>, String> {
    store.with(|store| store.issue(id))
}

/// Loads everything about an issue that is only saved in part or outdated.
#[tauri::command]
pub async fn load_issue(
    app: AppHandle,
    store: State<'_, LocalStore>,
    background: State<'_, sync::Background>,
    id: String,
) -> Result<(), String> {
    if is_demo() {
        return Ok(());
    }
    let loaded = background.login()?.issue(&id).await;
    let loaded = loaded.map_err(|error| error.to_string())?;
    let changed = store.with(|store| loaded.save(store))?;
    sync::notify(&app, changed);
    Ok(())
}

#[tauri::command(async)]
pub fn keep_issue(app: AppHandle, store: State<LocalStore>, id: &str) -> Result<(), String> {
    let changed = store.with(|store| store.keep_issue(id))?;
    sync::notify(&app, changed);
    Ok(())
}

#[tauri::command(async)]
pub fn assignable_people(store: State<LocalStore>, id: &str) -> Result<Vec<Person>, String> {
    store.with(|store| store.assignable_people(id))
}

#[tauri::command(async)]
pub fn issue_url(store: State<LocalStore>, id: &str) -> Result<String, String> {
    store.with(|store| store.issue_url(id))
}

#[tauri::command(async)]
pub fn list_changes(store: State<LocalStore>) -> Result<Changes, String> {
    store.with(|store| store.changes())
}

#[tauri::command(async)]
pub fn change_issue(
    store: State<LocalStore>,
    background: State<sync::Background>,
    id: &str,
    edit: Edit,
    before: Option<Edit>,
) -> Result<(), String> {
    store.with(|store| store.change_from(id, edit, before))?;
    background.issue_changed();
    Ok(())
}

#[tauri::command(async)]
pub fn retry_change(
    store: State<LocalStore>,
    background: State<sync::Background>,
    id: i64,
) -> Result<(), String> {
    store.with(|store| store.retry_change(id))?;
    background.issue_changed();
    Ok(())
}

#[tauri::command(async)]
pub fn discard_change(store: State<LocalStore>, id: i64) -> Result<(), String> {
    store.with(|store| store.discard_change(id))
}

#[tauri::command(async)]
pub fn list_priorities(store: State<LocalStore>) -> Result<Vec<Priority>, String> {
    store.with(|store| store.priorities())
}

#[tauri::command(async)]
pub fn list_labels(store: State<LocalStore>) -> Result<Vec<String>, String> {
    store.with(|store| store.labels())
}

#[tauri::command(async)]
pub fn possible_parents(
    store: State<LocalStore>,
    id: &str,
    query: &str,
) -> Result<Vec<Issue>, String> {
    store.with(|store| store.possible_parents(id, query))
}

#[tauri::command(async)]
pub fn read_draft(
    store: State<LocalStore>,
    id: &str,
    field: DraftField,
) -> Result<Option<Draft>, String> {
    store.with(|store| store.draft(id, field))
}

#[tauri::command(async)]
pub fn save_draft(
    store: State<LocalStore>,
    account: &str,
    id: &str,
    field: DraftField,
    draft: Option<Draft>,
) -> Result<(), String> {
    store.with(|store| store.save_draft_of(account, id, field, draft.as_ref()))
}
