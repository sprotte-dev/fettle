use fettle_core::{
    issue::{Issue, find_key},
    list::{IssueList, ListId, ListState, ProjectChoice},
};
use tauri::State;

use crate::LocalStore;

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

/// Tells the sync which list the user is looking at. Step 7A uses it.
#[tauri::command(async)]
pub fn show_list(list: ListId) {
    let _ = list;
}

#[tauri::command(async)]
pub fn list_projects(store: State<LocalStore>) -> Result<Vec<ProjectChoice>, String> {
    store.with(|store| store.projects())
}

#[tauri::command(async)]
pub fn choose_project(store: State<LocalStore>, id: &str, is_chosen: bool) -> Result<(), String> {
    store.with(|store| store.choose_project(id, is_chosen))
}

/// Finds only saved issues until step 7A asks Jira.
#[tauri::command(async)]
pub fn find_in_jira(store: State<LocalStore>, query: &str) -> Result<Vec<Issue>, String> {
    search_issues(store, query)
}

/// Finds only saved issues until step 7A asks Jira.
#[tauri::command(async)]
pub fn open_issue(store: State<LocalStore>, key_or_link: &str) -> Result<String, String> {
    let key = find_key(key_or_link).ok_or("This is not the key or link of an issue.")?;
    let id = store.with(|store| store.id_of_key(&key))?;
    id.ok_or(format!("{key} was not found."))
}
