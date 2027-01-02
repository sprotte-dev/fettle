#[cfg(debug_assertions)]
use fettle_core::demo;
use fettle_core::{
    change::{Changes, Draft, DraftField, Edit, IssueEdit, has_unfinished_picture},
    fields::{Field, FieldOption},
    issue::{Comment, HistoryEntry, Issue, IssueDetails, Person, Priority},
    store::{
        Store,
        several::{FormGroup, StatusChanges},
    },
    sync::lookup::Login,
};
use serde::Serialize;
use tauri::{AppHandle, State};

use crate::{LocalStore, is_demo, sync};

#[tauri::command(async)]
pub fn read_issue(
    store: State<LocalStore>,
    account: &str,
    id: &str,
) -> Result<Option<IssueDetails>, String> {
    store.read(account, |store| store.issue(id))
}

#[tauri::command(async)]
pub fn read_issue_row(
    store: State<LocalStore>,
    account: &str,
    id: &str,
) -> Result<Option<Issue>, String> {
    store.read(account, |store| store.issue_row(id))
}

/// Several issues as lists show them. With a field, `others` has its value unless Fettle would have to
/// ask Jira.
#[tauri::command(async)]
pub fn read_issue_rows(
    store: State<LocalStore>,
    account: &str,
    ids: Vec<String>,
    field_id: Option<&str>,
) -> Result<Vec<Issue>, String> {
    store.read(account, |store| store.issue_rows(&ids, field_id))
}

/// The same from Jira.
#[tauri::command]
pub async fn find_issue_rows(
    store: State<'_, LocalStore>,
    background: State<'_, sync::Background>,
    account: String,
    ids: Vec<String>,
    field_id: String,
) -> Result<Vec<Issue>, String> {
    if is_demo() {
        return store.read(&account, |store| store.issue_rows(&ids, Some(&field_id)));
    }
    let login = background.login_for_account(&store, &account)?;
    let found = login.issue_rows(&ids, &field_id).await;
    let found = found.map_err(|error| error.to_string())?;
    store.write(&account, |store| {
        store.show_found_for(login.account(), found)
    })
}

/// What the user can change in these issues, as far as Fettle knows.
#[tauri::command(async)]
pub fn forms_of(
    store: State<LocalStore>,
    account: &str,
    ids: Vec<String>,
) -> Result<Vec<FormGroup>, String> {
    store.read(account, |store| store.forms_of(&ids))
}

/// How the status of these issues can change, as far as Fettle knows.
#[tauri::command(async)]
pub fn transitions_of(
    store: State<LocalStore>,
    account: &str,
    ids: Vec<String>,
) -> Result<Vec<StatusChanges>, String> {
    store.read(account, |store| store.transitions_of(&ids))
}

/// Asks Jira how the status of these issues can change.
#[tauri::command]
pub async fn load_transitions(
    app: AppHandle,
    store: State<'_, LocalStore>,
    background: State<'_, sync::Background>,
    account: String,
    ids: Vec<String>,
) -> Result<(), String> {
    if is_demo() {
        return Ok(());
    }
    let login = background.login_for_account(&store, &account)?;
    let fields = store.read(&account, |store| store.fields_to_load())?;
    let loaded = login.transitions(&ids, &fields).await;
    let loaded = loaded.map_err(|error| error.to_string())?;
    let changed = store.write(&account, |store| loaded.save(store))?;
    sync::notify(&app, &account, changed);
    Ok(())
}

/// Loads everything about an issue that is only saved in part or outdated.
#[tauri::command]
pub async fn load_issue(
    app: AppHandle,
    store: State<'_, LocalStore>,
    background: State<'_, sync::Background>,
    account: String,
    id: String,
) -> Result<(), String> {
    if is_demo() {
        return Ok(());
    }
    let login = background.login_for_account(&store, &account)?;
    load(&app, &store, &login, &id).await
}

pub async fn load(
    app: &AppHandle,
    store: &LocalStore,
    login: &Login,
    id: &str,
) -> Result<(), String> {
    let loaded = login.issue(id).await;
    let loaded = loaded.map_err(|error| error.to_string())?;
    let changed = store.write(login.account(), |store| loaded.save(store))?;
    sync::notify(app, login.account(), changed);
    Ok(())
}

/// Asks Jira once for every project and type which tabs its own page has for the fields.
#[tauri::command]
pub async fn load_tabs(
    app: AppHandle,
    store: State<'_, LocalStore>,
    background: State<'_, sync::Background>,
    account: String,
    id: String,
) -> Result<(), String> {
    if is_demo() {
        return Ok(());
    }
    let login = background.login_for_account(&store, &account)?;
    let Some(details) = store.read(&account, |store| store.issue(&id))? else {
        return Ok(());
    };
    let tabs = login.tabs(&details.issue).await;
    if let Some(tabs) = tabs.map_err(|error| error.to_string())? {
        let save = |store: &mut Store| store.save_tabs(login.account(), &details.issue, &tabs);
        sync::notify(&app, &account, store.write(&account, save)?);
    }
    Ok(())
}

/// All comments, oldest first. The issue itself only has the latest ones.
#[tauri::command]
pub async fn all_comments(
    store: State<'_, LocalStore>,
    background: State<'_, sync::Background>,
    account: String,
    id: String,
) -> Result<Vec<Comment>, String> {
    #[cfg(debug_assertions)]
    if is_demo() {
        return store.read(&account, |store| demo::content::all_comments(store, &id));
    }
    let login = background.login_for_account(&store, &account)?;
    let comments = login.comments(&id).await;
    let comments = comments.map_err(|error| error.to_string())?;
    store.write(&account, |store| {
        store.save_pictures(
            login.account(),
            comments.iter().flat_map(|comment| &comment.author),
        )
    })?;
    Ok(comments)
}

/// Every change since someone has created the issue, oldest first.
#[tauri::command]
pub async fn issue_history(
    store: State<'_, LocalStore>,
    background: State<'_, sync::Background>,
    account: String,
    id: String,
) -> Result<Vec<HistoryEntry>, String> {
    #[cfg(debug_assertions)]
    if is_demo() {
        return store.read(&account, |store| demo::history::of(store, &id));
    }
    let login = background.login_for_account(&store, &account)?;
    let history = login.history(&id).await;
    let history = history.map_err(|error| error.to_string())?;
    store.write(&account, |store| {
        store.save_pictures(
            login.account(),
            history.iter().flat_map(|entry| &entry.author),
        )
    })?;
    Ok(history)
}

#[tauri::command(async)]
pub fn keep_issue(
    app: AppHandle,
    store: State<LocalStore>,
    account: &str,
    id: &str,
) -> Result<(), String> {
    let changed = store.write(account, |store| store.keep_issue(id))?;
    sync::notify(&app, account, changed);
    Ok(())
}

#[tauri::command(async)]
pub fn save_issues_in_tabs(
    app: AppHandle,
    store: State<LocalStore>,
    account: &str,
    ids: Vec<String>,
) -> Result<(), String> {
    let changed = store.own(account, |store, account| {
        store.save_issues_in_tabs(account, &ids)
    })?;
    sync::notify(&app, account, changed);
    Ok(())
}

#[tauri::command(async)]
pub fn assignable_people(
    store: State<LocalStore>,
    account: &str,
    id: &str,
) -> Result<Vec<Person>, String> {
    store.read(account, |store| store.assignable_people(id))
}

/// Finds people who can see the issue in all of Jira, for mentions.
#[tauri::command]
pub async fn find_people(
    store: State<'_, LocalStore>,
    background: State<'_, sync::Background>,
    account: String,
    id: String,
    query: String,
) -> Result<Vec<Person>, String> {
    if is_demo() {
        return Ok(Vec::new());
    }
    let Some(details) = store.read(&account, |store| store.issue(&id))? else {
        return Ok(Vec::new());
    };
    let login = background.login_for_account(&store, &account)?;
    let found = login.people(&details.issue.key, &query).await;
    let people = found.map_err(|error| error.to_string())?;
    store.write(&account, |store| {
        store.save_pictures(login.account(), &people)
    })?;
    Ok(people)
}

/// What the user can choose for a field, as Fettle remembers it. `None` until it was loaded once.
#[tauri::command(async)]
pub fn field_options(
    store: State<LocalStore>,
    account: &str,
    id: &str,
    field_id: &str,
) -> Result<Option<Vec<FieldOption>>, String> {
    store.read(account, |store| store.field_options(id, field_id))
}

/// Asks Jira what the user can choose for a field.
#[tauri::command]
pub async fn find_field_options(
    app: AppHandle,
    store: State<'_, LocalStore>,
    background: State<'_, sync::Background>,
    account: String,
    id: String,
    field: Field,
    query: String,
) -> Result<Vec<FieldOption>, String> {
    let saved = |store: &LocalStore| {
        let options = store.read(&account, |store| store.field_options(&id, &field.id))?;
        Ok(options.unwrap_or_default())
    };
    if is_demo() {
        return saved(&store);
    }
    let login = background.login_for_account(&store, &account)?;
    let Some(details) = store.read(&account, |store| store.issue(&id))? else {
        return Ok(Vec::new());
    };
    let project = details.issue.fields.project.as_ref();
    let project_id = project.map_or("", |project| &project.id);
    let found = login.find_options(project_id, &field, &query).await;
    let Some(options) = found.map_err(|error| error.to_string())? else {
        load(&app, &store, &login, &id).await?;
        return saved(&store);
    };
    if query.is_empty() {
        store.write(&account, |store| {
            store.save_field_options(login.account(), project_id, &field.id, &options)
        })?;
    }
    Ok(options)
}

#[tauri::command(async)]
pub fn issue_url(store: State<LocalStore>, account: &str, id: &str) -> Result<String, String> {
    store.read(account, |store| store.issue_url(id))
}

#[tauri::command(async)]
pub fn list_changes(store: State<LocalStore>, account: &str) -> Result<Changes, String> {
    store.read(account, |store| store.changes())
}

/// Jira would refuse the whole text.
pub fn expect_finished(text: &impl Serialize) -> Result<(), String> {
    if has_unfinished_picture(text) {
        return Err("A picture in this text is not attached yet. Wait for it or remove it.".into());
    }
    Ok(())
}

#[tauri::command(async)]
pub fn change_issue(
    store: State<LocalStore>,
    background: State<sync::Background>,
    account: &str,
    id: &str,
    edit: Edit,
    before: Option<Edit>,
) -> Result<(), String> {
    expect_finished(&edit)?;
    store.write(account, |store| store.change_for(account, id, edit, before))?;
    background.issue_changed();
    Ok(())
}

/// Saves the changes of several issues, or none of them.
#[tauri::command(async)]
pub fn change_several_issues(
    store: State<LocalStore>,
    background: State<sync::Background>,
    account: &str,
    edits: Vec<IssueEdit>,
) -> Result<(), String> {
    store.write(account, |store| store.change_issues_for(account, edits))?;
    background.issue_changed();
    Ok(())
}

/// Keeps these issues, even if the user's own changes take them out of every list.
#[tauri::command(async)]
pub fn save_selected_issues(
    store: State<LocalStore>,
    account: &str,
    ids: Vec<String>,
) -> Result<(), String> {
    store.own(account, |store, account| {
        store.save_selected_issues(account, &ids)
    })
}

/// The change that flags the issue as an impediment, or takes the flag away.
#[tauri::command(async)]
pub fn flag_edit(
    store: State<LocalStore>,
    account: &str,
    id: &str,
    is_flagged: bool,
) -> Result<Edit, String> {
    store.read(account, |store| store.flag_edit(id, is_flagged))
}

#[tauri::command(async)]
pub fn retry_change(
    store: State<LocalStore>,
    background: State<sync::Background>,
    account: &str,
    id: i64,
) -> Result<(), String> {
    store.write(account, |store| store.retry_change(id))?;
    background.issue_changed();
    Ok(())
}

/// Tries the same change of several issues again, or none of them.
#[tauri::command(async)]
pub fn retry_changes(
    store: State<LocalStore>,
    background: State<sync::Background>,
    account: &str,
    ids: Vec<i64>,
) -> Result<(), String> {
    store.write(account, |store| store.retry_changes(&ids))?;
    background.issue_changed();
    Ok(())
}

#[tauri::command(async)]
pub fn expect_editable(store: State<LocalStore>, account: &str, id: i64) -> Result<(), String> {
    store.read(account, |store| store.expect_editable(id))
}

#[tauri::command(async)]
pub fn discard_change(store: State<LocalStore>, account: &str, id: i64) -> Result<(), String> {
    store.write(account, |store| store.discard_change(id))
}

#[tauri::command(async)]
pub fn list_priorities(store: State<LocalStore>, account: &str) -> Result<Vec<Priority>, String> {
    store.read(account, |store| store.priorities())
}

#[tauri::command(async)]
pub fn list_labels(store: State<LocalStore>, account: &str) -> Result<Vec<String>, String> {
    store.read(account, |store| store.labels())
}

#[tauri::command(async)]
pub fn possible_parents(
    store: State<LocalStore>,
    account: &str,
    id: &str,
    query: &str,
) -> Result<Vec<Issue>, String> {
    store.read(account, |store| store.possible_parents(id, query))
}

#[tauri::command(async)]
pub fn unfinished_fields(
    store: State<LocalStore>,
    account: &str,
    id: &str,
) -> Result<Vec<DraftField>, String> {
    store.own(account, |store, account| {
        store.unfinished_fields(account, id)
    })
}

#[tauri::command(async)]
pub fn read_draft(
    store: State<LocalStore>,
    account: &str,
    id: &str,
    field: DraftField,
) -> Result<Option<Draft>, String> {
    store.own(account, |store, account| {
        store.draft_of(account, id, &field)
    })
}

#[tauri::command(async)]
pub fn save_draft(
    store: State<LocalStore>,
    account: &str,
    id: &str,
    field: DraftField,
    draft: Option<Draft>,
) -> Result<(), String> {
    store.own(account, |store, account| {
        store.save_draft_of(account, id, &field, draft.as_ref())
    })
}
