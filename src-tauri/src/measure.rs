//! Support for `bun run measure`: made-up issues and a way for the UI to print its results.

use std::{env, path::PathBuf, thread, time::Duration};

use fettle_core::{
    issue::{
        Comment, Fields, Issue, IssueDetails, Person, Priority, Status, StatusCategory, Transition,
    },
    store::{Store, StoreError, SyncState, Update},
};
use jiff::Timestamp;
use serde_json::json;
use tauri::AppHandle;

use crate::sync::publish;

const ISSUE_COUNT: usize = 5000;

/// A temporary database, so the measurement never touches real issues.
pub fn open_store() -> Result<Store, StoreError> {
    let mut store = Store::open(&database())?;
    store.apply(&update(0))?;
    Ok(store)
}

fn database() -> PathBuf {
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
    let statuses = [
        ("In Progress", StatusCategory::InProgress),
        ("To Do", StatusCategory::ToDo),
        ("Done", StatusCategory::Done),
    ]
    .map(|(name, category)| Status {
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
            assignee: Some(demo_person()),
            updated,
            is_mine: true,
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
                author: Some("Sam Potter".into()),
                created: Timestamp::now(),
                body: json!({ "type": "doc", "content": [paragraph] }),
                is_waiting: false,
                is_internal: false,
            })
            .collect(),
        comment_count: 20,
    }
}

fn demo_person() -> Person {
    Person {
        id: "demo".into(),
        name: "Demo Person".into(),
    }
}

#[tauri::command]
pub fn report(app: AppHandle, results: &str) {
    println!("{results}");
    app.exit(0);
}
