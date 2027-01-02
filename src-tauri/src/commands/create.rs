#[cfg(debug_assertions)]
use fettle_core::demo;
use fettle_core::{
    change::has_unfinished_picture,
    create::{CreateForm, CreateType, Creation, NewIssue, Unfinished},
    fields::{Field, FieldOption, Options},
    issue::{Issue, Person, Project},
    sync::create::Answer,
};
use serde_json::Value;
use tauri::{AppHandle, State};

use crate::{LocalStore, commands::issue::expect_finished, is_demo, sync};

#[tauri::command(async)]
pub fn unfinished_issue(store: State<LocalStore>, account: &str) -> Result<Unfinished, String> {
    store.own(account, |store, account| store.unfinished_issue(account))
}

#[tauri::command(async)]
pub fn save_new_issue(
    store: State<LocalStore>,
    account: &str,
    draft: Option<Value>,
) -> Result<(), String> {
    store.own(account, |store, account| {
        store.save_new_issue(account, draft.as_ref())
    })
}

#[tauri::command(async)]
pub fn create_types(
    store: State<LocalStore>,
    account: &str,
    project_id: &str,
) -> Result<Option<Vec<CreateType>>, String> {
    store.read(account, |store| store.create_types(project_id))
}

#[tauri::command]
pub async fn load_create_types(
    store: State<'_, LocalStore>,
    background: State<'_, sync::Background>,
    account: String,
    project_id: String,
) -> Result<Vec<CreateType>, String> {
    if is_demo() {
        return Ok(store
            .read(&account, |store| store.create_types(&project_id))?
            .unwrap_or_default());
    }
    let login = background.login_for_account(&store, &account)?;
    let types = login.create_types(&project_id).await;
    let types = types.map_err(|error| error.to_string())?;
    store.write(&account, |store| {
        store.save_create_types(login.account(), &project_id, &types)
    })?;
    Ok(types)
}

/// The window asks for the options of a field once it needs them, because there can be thousands.
#[tauri::command(async)]
pub fn create_form(
    store: State<LocalStore>,
    account: &str,
    project_id: &str,
    type_id: &str,
) -> Result<Option<CreateForm>, String> {
    let form = store.read(account, |store| store.create_form(project_id, type_id))?;
    Ok(form.map(without_options))
}

#[tauri::command]
pub async fn load_create_form(
    store: State<'_, LocalStore>,
    background: State<'_, sync::Background>,
    account: String,
    project_id: String,
    type_id: String,
) -> Result<CreateForm, String> {
    if is_demo() {
        let form = store.read(&account, |store| store.create_form(&project_id, &type_id))?;
        return Ok(without_options(form.unwrap_or_default()));
    }
    let login = background.login_for_account(&store, &account)?;
    let form = login.create_form(&project_id, &type_id).await;
    let form = form.map_err(|error| error.to_string())?;
    store.write(&account, |store| {
        store.save_create_form(login.account(), &project_id, &type_id, &form)
    })?;
    Ok(without_options(form))
}

fn without_options(form: CreateForm) -> CreateForm {
    CreateForm {
        options: Options::default(),
        ..form
    }
}

/// Everyone who can work on the project, the user first.
#[tauri::command]
pub async fn people_in_project(
    store: State<'_, LocalStore>,
    background: State<'_, sync::Background>,
    account: String,
    project: Project,
) -> Result<Vec<Person>, String> {
    if let Some(people) = store.read(&account, |store| store.people_in_project(&project.key))? {
        return Ok(people);
    }
    // The sync only loads them for projects with saved issues.
    let login = background.login_for_account(&store, &account)?;
    let people = login.assignable_people(&project.key).await;
    let people = people.map_err(|error| error.to_string())?;
    store.write(&account, |store| {
        store.save_people_for(login.account(), &project.key, people)
    })
}

/// Everyone who can see the project, by the beginning of their name.
#[tauri::command]
pub async fn find_people_in_project(
    store: State<'_, LocalStore>,
    background: State<'_, sync::Background>,
    account: String,
    project: Project,
    query: String,
) -> Result<Vec<Person>, String> {
    if is_demo() {
        return Ok(Vec::new());
    }
    let login = background.login_for_account(&store, &account)?;
    let found = login.people_of_project(&project.key, &query).await;
    let people = found.map_err(|error| error.to_string())?;
    store.write(&account, |store| {
        store.save_pictures(login.account(), &people)
    })?;
    Ok(people)
}

/// What the user can choose for a field, as Fettle remembers it. `None` until it was loaded once.
#[tauri::command(async)]
pub fn options_for_new(
    store: State<LocalStore>,
    account: &str,
    project_id: &str,
    type_id: &str,
    field_id: &str,
) -> Result<Option<Vec<FieldOption>>, String> {
    store.read(account, |store| {
        store.options_for_new(project_id, type_id, field_id)
    })
}

/// Asks Jira what the user can choose for a field. What only the form tells is known already.
#[tauri::command]
pub async fn find_options_for_new(
    store: State<'_, LocalStore>,
    background: State<'_, sync::Background>,
    account: String,
    project_id: String,
    type_id: String,
    field: Field,
    query: String,
) -> Result<Vec<FieldOption>, String> {
    let saved = || {
        let options = store.read(&account, |store| {
            store.options_for_new(&project_id, &type_id, &field.id)
        })?;
        Ok(options.unwrap_or_default())
    };
    if is_demo() {
        return saved();
    }
    let login = background.login_for_account(&store, &account)?;
    let found = login.find_options(&project_id, &field, &query).await;
    let Some(options) = found.map_err(|error| error.to_string())? else {
        return saved();
    };
    if query.is_empty() {
        store.write(&account, |store| {
            store.save_field_options(login.account(), &project_id, &field.id, &options)
        })?;
    }
    Ok(options)
}

#[tauri::command(async)]
pub fn parents_in_project(
    store: State<LocalStore>,
    account: &str,
    project_id: &str,
    preferred: Vec<String>,
    query: &str,
) -> Result<Vec<Issue>, String> {
    store.read(account, |store| {
        store.parents_in_project(project_id, &preferred, query)
    })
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
    draft: Option<Value>,
) -> Result<Creation, String> {
    expect_finished(&issue)?;
    #[cfg(debug_assertions)]
    if is_demo() {
        let (creation, changed) = store.write(&account, |store| demo::create(store, issue))?;
        sync::notify(&app, &account, changed);
        return Ok(creation);
    }
    let login = background.login_for_account(&store, &account)?;
    let open = store.read(&account, |store| store.attempt(&account))?;
    let answer = if let Some(attempt) = open.filter(|_| is_again) {
        login.create_again(&issue, &attempt).await
    } else {
        let attempt = store.write(&account, |store| {
            store.begin_creation_with_draft(&account, &issue.project.id, draft.as_ref())
        })?;
        let answer = login.create(&issue, &attempt).await;
        if answer.is_err() {
            store.own(&account, |store, account| store.forget_attempt(account))?;
        }
        answer
    };
    let mut answer = answer.map_err(|error| error.to_string())?;
    if has_unfinished_picture(&draft) {
        answer = answer.expect_issue();
    }
    Ok(finish(&app, &store, &background, &account, answer))
}

/// Looks for an issue after a lost response. `None` when Jira does not show it.
#[tauri::command]
pub async fn find_created_issue(
    app: AppHandle,
    store: State<'_, LocalStore>,
    background: State<'_, sync::Background>,
    account: String,
) -> Result<Option<Creation>, String> {
    let login = background.login_for_account(&store, &account)?;
    let Some(attempt) = store.read(&account, |store| store.attempt(&account))? else {
        return Ok(None);
    };
    let found = login.find_created(&attempt).await;
    let found = found.map_err(|error| error.to_string())?;
    Ok(found.map(|answer| finish(&app, &store, &background, &account, answer)))
}

/// Allows sending another issue, because the user knows what became of the last one or gives it up.
#[tauri::command(async)]
pub fn forget_attempt(store: State<LocalStore>, account: &str) -> Result<(), String> {
    store.own(account, |store, account| store.forget_attempt(account))
}

#[tauri::command(async)]
pub fn project_url(store: State<LocalStore>, account: &str, id: &str) -> Result<String, String> {
    store.read(account, |store| store.project_url(id))
}

fn finish(
    app: &AppHandle,
    store: &LocalStore,
    background: &sync::Background,
    account: &str,
    answer: Answer,
) -> Creation {
    // Even if saving fails, the user has to know what became of the issue. The attempt stays then,
    // until the window says that it is over.
    if let Ok(changed) = store.own(account, |store, _| answer.save(store)) {
        sync::notify(app, account, changed);
    }
    let creation = answer.into_creation();
    if matches!(creation, Creation::Created { .. }) {
        background.compare_lists();
    }
    creation
}
