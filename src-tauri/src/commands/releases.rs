#[cfg(debug_assertions)]
use fettle_core::demo;
use fettle_core::{
    list::{NewRelease, ReleaseChange},
    sync::releases::ReleaseOutcome,
};
use tauri::{AppHandle, State};

#[cfg(debug_assertions)]
use crate::is_demo;
use crate::{LocalStore, sync, sync::Background};

#[tauri::command]
pub async fn create_release(
    app: AppHandle,
    store: State<'_, LocalStore>,
    background: State<'_, Background>,
    account: String,
    project_id: String,
    release: NewRelease,
) -> Result<(), String> {
    #[cfg(debug_assertions)]
    if is_demo() {
        let changed = store.write(&account, |store| {
            demo::releases::create(store, &project_id, release)
        })?;
        sync::notify(&app, &account, changed);
        return Ok(());
    }
    let login = background.login_for_account(&store, &account)?;
    let created = login.create_release(&project_id, &release).await;
    let created = created.map_err(|error| error.to_string())?;
    show(&app, &store, &background, &account, &created)
}

#[tauri::command]
pub async fn change_release(
    app: AppHandle,
    store: State<'_, LocalStore>,
    background: State<'_, Background>,
    account: String,
    id: String,
    change: ReleaseChange,
) -> Result<(), String> {
    #[cfg(debug_assertions)]
    if is_demo() {
        let changed = store.write(&account, |store| demo::releases::change(store, &id, change))?;
        sync::notify(&app, &account, changed);
        return Ok(());
    }
    let login = background.login_for_account(&store, &account)?;
    let changed = login.change_release(&id, &change).await;
    let changed = changed.map_err(|error| error.to_string())?;
    show(&app, &store, &background, &account, &changed)
}

/// Without `move_to`, its issues are in no release afterwards.
#[tauri::command]
pub async fn delete_release(
    app: AppHandle,
    store: State<'_, LocalStore>,
    background: State<'_, Background>,
    account: String,
    id: String,
    move_to: Option<String>,
) -> Result<(), String> {
    #[cfg(debug_assertions)]
    if is_demo() {
        let changed = store.write(&account, |store| {
            demo::releases::delete(store, &id, move_to.as_deref())
        })?;
        sync::notify(&app, &account, changed);
        return Ok(());
    }
    let login = background.login_for_account(&store, &account)?;
    let deleted = login.delete_release(&id, move_to.as_deref()).await;
    let deleted = deleted.map_err(|error| error.to_string())?;
    show(&app, &store, &background, &account, &deleted)
}

/// How many issues would move to another release when this one is finished.
#[tauri::command]
pub async fn count_unresolved(
    store: State<'_, LocalStore>,
    background: State<'_, Background>,
    account: String,
    id: String,
) -> Result<u64, String> {
    #[cfg(debug_assertions)]
    if is_demo() {
        return store.read(&account, |store| {
            demo::releases::count_unresolved(store, &id)
        });
    }
    let login = background.login_for_account(&store, &account)?;
    let count = login.count_unresolved(&id).await;
    count.map_err(|error| error.to_string())
}

/// Shows the answer of Jira at once. Which issues have moved comes with the next comparison.
fn show(
    app: &AppHandle,
    store: &LocalStore,
    background: &Background,
    account: &str,
    outcome: &ReleaseOutcome,
) -> Result<(), String> {
    let changed = store.write(account, |store| outcome.save(store))?;
    sync::notify(app, account, changed);
    background.compare_lists();
    Ok(())
}
