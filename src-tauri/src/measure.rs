//! Support for `bun run measure`: made-up issues and a way for the UI to print its results.

use std::{path::PathBuf, sync::OnceLock, thread, time::Duration};

use fettle_core::{
    accounts::Accounts,
    issue::{
        Comment, Content, Fields, Issue, IssueDetails, Person, Priority, Project, Status,
        StatusCategory, Transition,
    },
    list::{Board, BoardKind, Column, ListId, ListState},
    store::{Store, StoreError, SyncState, Update},
};
use jiff::Timestamp;
use serde_json::json;
use tauri::AppHandle;

use crate::sync::publish;

const ISSUE_COUNT: usize = 10_000;
const MINE: usize = ISSUE_COUNT / 2;
/// Fettle loads no more for a board.
const ON_BOARD: usize = 1000;
const STATUSES: [(&str, StatusCategory); 3] = [
    ("In Progress", StatusCategory::InProgress),
    ("To Do", StatusCategory::ToDo),
    ("Done", StatusCategory::Done),
];

const ACCOUNT: &str = "demo";

static FOLDER: OnceLock<PathBuf> = OnceLock::new();

pub fn run(app: tauri::App) {
    let folder = tempfile::tempdir().expect("could not create the measurement folder");
    FOLDER
        .set(folder.path().to_owned())
        .expect("one run per process");
    prepare().expect("could not make up the issues");
    // The usual app.run exits the process before the temporary folder can be removed.
    let code = app.run_return(|_, _| {});
    drop(folder);
    std::process::exit(code);
}

pub fn accounts() -> Accounts {
    let folder = FOLDER.get().expect("the measurement has started");
    Accounts::new(folder, "fettle", "accounts")
}

#[tauri::command]
pub fn measure_mode() -> bool {
    true
}

fn prepare() -> Result<(), StoreError> {
    let mut store = Store::open(&accounts().first_database())?;
    seed(&mut store, &issues(0))
}

fn seed(store: &mut Store, issues: &[IssueDetails]) -> Result<(), StoreError> {
    // The lists need an account, and a sync discards issues that are in no list yet.
    store.apply(&update(Vec::new()))?;
    add_project(store)?;
    store.save_issues(issues)?;
    Ok(())
}

/// A project with all other issues, and a board with some of them.
fn add_project(store: &mut Store) -> Result<(), StoreError> {
    let project = Project {
        id: "1".into(),
        key: "DEMO".into(),
        name: "Kettles".into(),
    };
    store.save_projects(&[project])?;
    store.choose_project("1", true)?;
    let board = Board {
        id: "1".into(),
        name: "Kettle board".into(),
        project_id: "1".into(),
        kind: BoardKind::Kanban,
        columns: Some(
            STATUSES
                .iter()
                .map(|(name, _)| Column {
                    name: (*name).into(),
                    status_ids: vec![(*name).into()],
                })
                .collect(),
        ),
        sprints: Vec::new(),
        swimlanes: None,
    };
    store.save_board(&board)?;

    let others: Vec<_> = (MINE + 1..=ISSUE_COUNT).map(|id| id.to_string()).collect();
    let synced = ListState {
        synced: Some(Timestamp::now()),
        ..Default::default()
    };
    for (list, ids) in [
        (ListId::Project("1".into()), &others[..]),
        (ListId::Board("1".into()), &others[..ON_BOARD]),
    ] {
        store.save_list(&list, ids)?;
        store.save_list_state(&list, &synced)?;
    }
    Ok(())
}

fn issues(round: usize) -> Vec<IssueDetails> {
    (1..=ISSUE_COUNT)
        .map(|number| made_up_issue(number, round))
        .collect()
}

/// A sync in which every issue changed.
fn update(issues: Vec<IssueDetails>) -> Update {
    Update {
        mine: (1..=MINE).map(|id| id.to_string()).collect(),
        in_sprint: Vec::new(),
        issues,
        state: SyncState {
            account: ACCOUNT.into(),
            site: "https://example.atlassian.net".into(),
            user: demo_person(),
            synced: Timestamp::now(),
            fully_synced: Timestamp::now(),
        },
    }
}

/// Acts like a sync that changes all issues again and again, so that the UI can measure how
/// smooth it stays meanwhile.
#[tauri::command]
pub async fn change_issues(app: AppHandle) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        let mut store = Store::open(&accounts().shown_database()?)?;
        for round in 1..=10 {
            let changed = store.apply(&update(issues(round)))?;
            publish(&app, Some(ACCOUNT), None, changed, None);
            if round < 10 {
                thread::sleep(Duration::from_millis(100));
            }
        }
        Ok::<_, StoreError>(())
    })
    .await
    .map_err(|error| error.to_string())?
    .map_err(|error| error.to_string())
}

fn made_up_issue(number: usize, round: usize) -> IssueDetails {
    let statuses = STATUSES.map(|(name, category)| Status {
        id: name.into(),
        name: name.into(),
        category,
    });
    let paragraph = json!({ "type": "paragraph", "content": [
        { "type": "text", "text": "The kettle should whistle as soon as the water boils. ".repeat(5) },
    ] });
    let updated = format!("2026-12-01T{:02}:{:02}:00Z", number / 60 % 24, number % 60)
        .parse()
        .expect("the time is valid");
    IssueDetails {
        issue: Issue {
            id: number.to_string(),
            key: format!("DEMO-{number}"),
            summary: format!("Kettle number {number} did not whistle {round} times"),
            status: statuses[number % 3].clone(),
            priority: Some(Priority {
                id: "3".into(),
                name: "Medium".into(),
            }),
            assignee: (number <= MINE).then(demo_person),
            updated,
            is_mine: number <= MINE,
            in_sprint: false,
            is_flagged: false,
            impediment: None,
            fields: Fields::default(),
            is_complete: true,
        },
        details_from: Some(updated),
        description: Some(json!({ "type": "doc", "content": vec![&paragraph; 10] })),
        transitions: Some(
            statuses
                .into_iter()
                .map(|to| Transition {
                    id: to.id.clone(),
                    to,
                    needs_input: false,
                    resolutions: Vec::new(),
                    fields: Vec::new(),
                    optional: Some(Vec::new()),
                    options: Default::default(),
                    has_unknown_form: false,
                })
                .collect(),
        ),
        resolution: None,
        comments: (0..20)
            .map(|index| Comment {
                id: index.to_string(),
                parent_id: None,
                updated: None,
                author: Some(demo_person()),
                created: Timestamp::now(),
                body: json!({ "type": "doc", "content": [paragraph] }),
                is_waiting: false,
                is_internal: false,
            })
            .collect(),
        comment_count: 20,
        content: Some(Content::default()),
        tabs: None,
        own_comments: Default::default(),
    }
}

fn demo_person() -> Person {
    Person {
        id: "demo".into(),
        name: "Demo Person".into(),
        picture: None,
    }
}

#[tauri::command]
pub fn report(app: AppHandle, results: &str, failed: bool) {
    if failed {
        eprintln!("{results}");
    } else {
        println!("{results}");
    }
    app.exit(i32::from(failed));
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_fresh_store_keeps_issues_on_and_off_the_board() {
        let folder = tempfile::tempdir().unwrap();
        let path = folder.path().join("fettle.db");
        let mut store = Store::open(&path).unwrap();
        let sample = [MINE, MINE + 1, ISSUE_COUNT].map(|id| made_up_issue(id, 0));
        seed(&mut store, &sample).unwrap();

        let reader = Store::open(&path).unwrap();
        let ids = |list| {
            reader
                .list(&list)
                .unwrap()
                .issues
                .into_iter()
                .map(|issue| issue.id)
                .collect::<Vec<_>>()
        };
        assert_eq!(ids(ListId::Mine), ["5000"]);
        assert_eq!(ids(ListId::Board("1".into())), ["5001"]);
        let project = ids(ListId::Project("1".into()));
        assert_eq!(project.len(), 2);
        assert!(project.iter().any(|id| id == "10000"));
    }
}
