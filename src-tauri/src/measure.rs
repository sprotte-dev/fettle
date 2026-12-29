//! Support for `bun run measure`: made-up issues and a way for the UI to print its results.

use std::{env, path::PathBuf, thread, time::Duration};

use fettle_core::{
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

/// Half of them are assigned to the user.
const ISSUE_COUNT: usize = 10_000;
const MINE: usize = ISSUE_COUNT / 2;
/// Fettle loads no more for a board.
const ON_BOARD: usize = 1000;
const STATUSES: [(&str, StatusCategory); 3] = [
    ("In Progress", StatusCategory::InProgress),
    ("To Do", StatusCategory::ToDo),
    ("Done", StatusCategory::Done),
];

/// A temporary database, so the measurement never touches real issues.
pub fn open_store() -> Result<Store, StoreError> {
    let mut store = Store::open(&database())?;
    store.apply(&update(0))?;
    add_project(&mut store)?;
    Ok(store)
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

pub fn database() -> PathBuf {
    env::temp_dir().join("fettle-measure/fettle.db")
}

/// A sync in which every issue changed.
fn update(round: usize) -> Update {
    let issues: Vec<_> = (1..=ISSUE_COUNT)
        .map(|number| made_up_issue(number, round))
        .collect();
    Update {
        mine: issues
            .iter()
            .filter(|details| details.issue.is_mine)
            .map(|details| details.issue.id.clone())
            .collect(),
        in_sprint: Vec::new(),
        issues,
        state: SyncState {
            account: "demo".into(),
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
pub fn change_issues(app: AppHandle) {
    thread::spawn(move || {
        let mut store = Store::open(&database()).expect("the database is open already");
        for round in 1..=10 {
            let changed = store.apply(&update(round)).expect("the update is valid");
            publish(&app, None, changed, None);
            thread::sleep(Duration::from_millis(100));
        }
    });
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
                    has_unknown_form: false,
                })
                .collect(),
        ),
        comments: (0..20)
            .map(|index| Comment {
                id: index.to_string(),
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
pub fn report(app: AppHandle, results: &str) {
    println!("{results}");
    app.exit(0);
}
