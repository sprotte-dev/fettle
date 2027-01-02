use std::{collections::BTreeMap, sync::Mutex};

#[cfg(debug_assertions)]
use fettle_core::demo;
use fettle_core::{
    issue::{LinkType, WebLink},
    jira::links::{NewWebLink, WebLinkError},
    sync::lookup::Login,
};
use tauri::{AppHandle, State};

use crate::{
    LocalStore,
    commands::issue::load,
    is_demo,
    sync::{self, Background},
};

/// The number of the latest request for the web links of every issue.
static LATEST: Mutex<BTreeMap<String, u64>> = Mutex::new(BTreeMap::new());

/// Loads the links to other websites, which do not come with the issue.
#[tauri::command]
pub async fn load_web_links(
    app: AppHandle,
    store: State<'_, LocalStore>,
    background: State<'_, Background>,
    account: String,
    id: String,
) -> Result<(), String> {
    if is_demo() {
        return Ok(());
    }
    reload_web_links(
        &app,
        &store,
        &background.login_for_account(&store, &account)?,
        &id,
    )
    .await
}

async fn reload_web_links(
    app: &AppHandle,
    store: &LocalStore,
    login: &Login,
    id: &str,
) -> Result<(), String> {
    let latest = || LATEST.lock().expect("no earlier request panicked");
    let request = {
        let mut latest = latest();
        let number = latest.entry(id.to_owned()).or_default();
        *number += 1;
        *number
    };
    let links = login.web_links(id).await;
    let links = links.map_err(|error| error.to_string())?;
    // A slow older answer must not replace a newer one.
    let latest = latest();
    if latest[id] != request {
        return Ok(());
    }
    let changed = store.write(login.account(), |store| {
        store.save_web_links(login.account(), id, links)
    })?;
    sync::notify(app, login.account(), changed);
    Ok(())
}

#[tauri::command]
pub async fn add_web_link(
    app: AppHandle,
    store: State<'_, LocalStore>,
    background: State<'_, Background>,
    account: String,
    issue_id: String,
    link: NewWebLink,
) -> Result<(), String> {
    #[cfg(debug_assertions)]
    if is_demo() {
        let add = |store: &mut _| demo::content::add_web_link(store, &issue_id, link);
        sync::notify(&app, &account, store.write(&account, add)?);
        return Ok(());
    }
    let login = background.login_for_account(&store, &account)?;
    let added = login.add_web_link(&issue_id, link).await;
    show_web_links(&app, &store, &login, &issue_id, added).await
}

#[tauri::command]
pub async fn remove_web_link(
    app: AppHandle,
    store: State<'_, LocalStore>,
    background: State<'_, Background>,
    account: String,
    issue_id: String,
    link: WebLink,
) -> Result<(), String> {
    #[cfg(debug_assertions)]
    if is_demo() {
        let remove = |store: &mut _| demo::content::remove_web_link(store, &issue_id, &link.id);
        sync::notify(&app, &account, store.write(&account, remove)?);
        return Ok(());
    }
    let login = background.login_for_account(&store, &account)?;
    let removed = login.remove_web_link(&issue_id, &link).await;
    show_web_links(&app, &store, &login, &issue_id, removed).await
}

/// Loads them after a change, also when it was refused because they are not as the user saw them.
/// When Jira does not answer, that would only make the user wait twice.
async fn show_web_links(
    app: &AppHandle,
    store: &LocalStore,
    login: &Login,
    id: &str,
    result: Result<(), WebLinkError>,
) -> Result<(), String> {
    if !matches!(result, Err(WebLinkError::Jira(_))) {
        // When this fails, they are loaded the next time that the issue is opened.
        let _ = reload_web_links(app, store, login, id).await;
    }
    result.map_err(|error| error.to_string())
}

#[tauri::command]
pub async fn link_types(
    store: State<'_, LocalStore>,
    background: State<'_, Background>,
    account: String,
) -> Result<Vec<LinkType>, String> {
    #[cfg(debug_assertions)]
    if is_demo() {
        return Ok(demo::content::link_types());
    }
    let types = background
        .login_for_account(&store, &account)?
        .link_types()
        .await;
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
        let changed = store.write(&account, |store| {
            demo::content::add_link(store, &type_id, &from, &to)
        })?;
        sync::notify(&app, &account, changed);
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
        let changed = store.write(&account, |store| {
            let mut changed = demo::content::remove_link(store, &issue_id, &link_id)?;
            changed.extend(demo::content::remove_link(store, &other_id, &link_id)?);
            Ok(changed)
        })?;
        sync::notify(&app, &account, changed);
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
        if matches!(
            store.read(login.account(), |store| store.issue(id)),
            Ok(Some(_))
        ) {
            let _ = load(app, store, login, id).await;
        }
    }
}
