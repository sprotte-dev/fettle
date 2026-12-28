#[cfg(debug_assertions)]
use fettle_core::demo;
use fettle_core::{
    create::{CreateForm, CreateType, Creation, NewIssue, Unfinished},
    issue::{Issue, Person, Project},
    sync::{create::Answer, lookup::Login},
};
use serde_json::Value;
use tauri::{AppHandle, State};

use crate::{LocalStore, is_demo, sync};

#[tauri::command(async)]
pub fn unfinished_issue(store: State<LocalStore>) -> Result<Unfinished, String> {
    store.with(|store| store.unfinished_issue())
}

#[tauri::command(async)]
pub fn save_new_issue(
    store: State<LocalStore>,
    account: &str,
    draft: Option<Value>,
) -> Result<(), String> {
    store.with(|store| store.save_new_issue(account, draft.as_ref()))
}

#[tauri::command(async)]
pub fn create_types(
    store: State<LocalStore>,
    project_id: &str,
) -> Result<Option<Vec<CreateType>>, String> {
    store.with(|store| store.create_types(project_id))
}

#[tauri::command]
pub async fn load_create_types(
    store: State<'_, LocalStore>,
    background: State<'_, sync::Background>,
    project_id: String,
) -> Result<Vec<CreateType>, String> {
    if is_demo() {
        return Ok(store
            .with(|store| store.create_types(&project_id))?
            .unwrap_or_default());
    }
    let login = background.login()?;
    let types = login.create_types(&project_id).await;
    let types = types.map_err(|error| error.to_string())?;
    store.with(|store| store.save_create_types(login.account(), &project_id, &types))?;
    Ok(types)
}

#[tauri::command(async)]
pub fn create_form(
    store: State<LocalStore>,
    project_id: &str,
    type_id: &str,
) -> Result<Option<CreateForm>, String> {
    store.with(|store| store.create_form(project_id, type_id))
}

#[tauri::command]
pub async fn load_create_form(
    store: State<'_, LocalStore>,
    background: State<'_, sync::Background>,
    project_id: String,
    type_id: String,
) -> Result<CreateForm, String> {
    if is_demo() {
        return Ok(store
            .with(|store| store.create_form(&project_id, &type_id))?
            .unwrap_or_default());
    }
    let login = background.login()?;
    let form = login.create_form(&project_id, &type_id).await;
    let form = form.map_err(|error| error.to_string())?;
    store.with(|store| store.save_create_form(login.account(), &project_id, &type_id, &form))?;
    Ok(form)
}

/// Everyone who can work on the project, the user first.
#[tauri::command]
pub async fn people_in_project(
    store: State<'_, LocalStore>,
    background: State<'_, sync::Background>,
    project: Project,
) -> Result<Vec<Person>, String> {
    let saved = || store.with(|store| store.people_in_project(&project.key));
    if let Some(people) = saved()? {
        return Ok(people);
    }
    // The sync only loads them for projects with saved issues.
    let people = background.login()?.assignable_people(&project.key).await;
    let people = people.map_err(|error| error.to_string())?;
    store.with(|store| store.save_people(&project.key, &people))?;
    Ok(saved()?.unwrap_or_default())
}

#[tauri::command(async)]
pub fn parents_in_project(
    store: State<LocalStore>,
    project_id: &str,
    preferred: Vec<String>,
    query: &str,
) -> Result<Vec<Issue>, String> {
    store.with(|store| store.parents_in_project(project_id, &preferred, query))
}

/// Creates the issue in Jira. After an error, Jira does not have it, at least not from this time.
/// `is_again` is for an issue that Jira may have from the first time.
#[tauri::command]
pub async fn create_issue(
    app: AppHandle,
    store: State<'_, LocalStore>,
    background: State<'_, sync::Background>,
    account: String,
    issue: NewIssue,
    is_again: bool,
) -> Result<Creation, String> {
    #[cfg(debug_assertions)]
    if is_demo() {
        let (creation, changed) = store.with(|store| demo::create(store, issue))?;
        sync::notify(&app, changed);
        return Ok(creation);
    }
    let login = login_of(&background, &account)?;
    let open = store.with(|store| store.attempt(&account))?;
    let answer = if let Some(attempt) = open.filter(|_| is_again) {
        login.create_again(&issue, &attempt).await
    } else {
        let attempt = store.with(|store| store.begin_creation(&account, &issue.project.id))?;
        let answer = login.create(&issue, &attempt).await;
        if answer.is_err() {
            store.with(|store| store.forget_attempt(&account))?;
        }
        answer
    };
    let answer = answer.map_err(|error| error.to_string())?;
    Ok(finish(&app, &store, &background, answer))
}

/// Looks for an issue after a lost response. `None` when Jira does not show it.
#[tauri::command]
pub async fn find_created_issue(
    app: AppHandle,
    store: State<'_, LocalStore>,
    background: State<'_, sync::Background>,
    account: String,
) -> Result<Option<Creation>, String> {
    let login = login_of(&background, &account)?;
    let Some(attempt) = store.with(|store| store.attempt(&account))? else {
        return Ok(None);
    };
    let found = login.find_created(&attempt).await;
    let found = found.map_err(|error| error.to_string())?;
    Ok(found.map(|answer| finish(&app, &store, &background, answer)))
}

/// Allows sending another issue, because the user knows what became of the last one or gives it up.
#[tauri::command(async)]
pub fn forget_attempt(store: State<LocalStore>, account: &str) -> Result<(), String> {
    store.with(|store| store.forget_attempt(account))
}

#[tauri::command(async)]
pub fn project_url(store: State<LocalStore>, id: &str) -> Result<String, String> {
    store.with(|store| store.project_url(id))
}

/// The login, as long as it belongs to the account the window has written the issue for.
fn login_of(background: &sync::Background, account: &str) -> Result<Login, String> {
    let login = background.login()?;
    if login.account() != account {
        return Err("Fettle has switched to another account.".to_owned());
    }
    Ok(login)
}

fn finish(
    app: &AppHandle,
    store: &LocalStore,
    background: &sync::Background,
    answer: Answer,
) -> Creation {
    // Even if saving fails, the user has to know what became of the issue. The attempt stays then,
    // until the window says that it is over.
    if let Ok(changed) = store.with(|store| answer.save(store)) {
        sync::notify(app, changed);
    }
    let creation = answer.into_creation();
    if matches!(creation, Creation::Created { .. }) {
        background.issue_created();
    }
    creation
}
