//! Support for `bun run measure`: made-up issues and a way for the UI to print its results.

use std::{env, path::PathBuf, thread, time::Duration};

use fettle_core::{
    issue::{Issue, IssueDetails, StatusCategory},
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
            store.apply(&update(round)).expect("the update is valid");
            publish(&app, None, Ok(true));
            thread::sleep(Duration::from_millis(100));
        }
    });
}

fn made_up_issue(number: usize, round: usize) -> IssueDetails {
    let (status, status_category) = match number % 3 {
        0 => ("In Progress", StatusCategory::InProgress),
        1 => ("To Do", StatusCategory::ToDo),
        _ => ("Done", StatusCategory::Done),
    };
    let paragraph = json!({ "type": "paragraph", "content": [
        { "type": "text", "text": "The kettle should whistle as soon as the water boils. ".repeat(5) },
    ] });
    IssueDetails {
        issue: Issue {
            id: number.to_string(),
            key: format!("DEMO-{number}"),
            summary: format!("Kettle number {number} did not whistle {round} times"),
            status: status.into(),
            status_category,
            priority: Some("Medium".into()),
            assignee: Some("Sam Potter".into()),
            updated: format!("2026-12-01T{:02}:{:02}:00Z", number / 60 % 24, number % 60)
                .parse()
                .expect("the time is valid"),
            is_mine: true,
            in_sprint: false,
        },
        description: Some(json!({ "type": "doc", "content": vec![paragraph; 10] })),
    }
}

#[tauri::command]
pub fn report(app: AppHandle, results: &str) {
    println!("{results}");
    app.exit(0);
}
