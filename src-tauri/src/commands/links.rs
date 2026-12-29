#[cfg(debug_assertions)]
use fettle_core::demo;
use fettle_core::{issue::LinkType, sync::lookup::Login};
use tauri::{AppHandle, State};

#[cfg(debug_assertions)]
use crate::is_demo;
use crate::{LocalStore, commands::issue::load, sync::Background};

#[tauri::command]
pub async fn link_types(
    store: State<'_, LocalStore>,
    background: State<'_, Background>,
) -> Result<Vec<LinkType>, String> {
    #[cfg(debug_assertions)]
    if is_demo() {
        return Ok(demo::content::link_types());
    }
    let types = background.login_for(&store)?.link_types().await;
    types.map_err(|error| error.to_string())
}

/// `from` does to `to` what the type calls `outward`.
#[tauri::command]
pub async fn add_link(
    app: AppHandle,
    store: State<'_, LocalStore>,
    background: State<'_, Background>,
    account: String,
    type_id: String,
    from: String,
    to: String,
) -> Result<(), String> {
    #[cfg(debug_assertions)]
    if is_demo() {
        let changed = store.with(|store| demo::content::add_link(store, &type_id, &from, &to))?;
        crate::sync::notify(&app, changed);
        return Ok(());
    }
    let login = background.login_for_account(&store, &account)?;
    let added = login.add_link(&type_id, &from, &to).await;
    added.map_err(|error| error.to_string())?;
    load_both(&app, &store, &login, [&from, &to]).await;
    Ok(())
}

#[tauri::command]
pub async fn remove_link(
    app: AppHandle,
    store: State<'_, LocalStore>,
    background: State<'_, Background>,
    account: String,
    issue_id: String,
    other_id: String,
    link_id: String,
) -> Result<(), String> {
    #[cfg(debug_assertions)]
    if is_demo() {
        let changed = store.with(|store| {
            let mut changed = demo::content::remove_link(store, &issue_id, &link_id)?;
            changed.extend(demo::content::remove_link(store, &other_id, &link_id)?);
            Ok(changed)
        })?;
        crate::sync::notify(&app, changed);
        return Ok(());
    }
    let login = background.login_for_account(&store, &account)?;
    let removed = login.remove_link(&issue_id, &other_id, &link_id).await;
    removed.map_err(|error| error.to_string())?;
    load_both(&app, &store, &login, [&issue_id, &other_id]).await;
    Ok(())
}

/// Shows the change on the pages of both issues. Jira has it already, so when this fails, the next
/// sync brings it.
async fn load_both(app: &AppHandle, store: &LocalStore, login: &Login, ids: [&str; 2]) {
    for id in ids {
        // An issue that is not saved has no page yet.
        if matches!(store.with(|store| store.issue(id)), Ok(Some(_))) {
            let _ = load(app, store, login, id).await;
        }
    }
}
