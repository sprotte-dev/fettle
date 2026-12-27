//! Support for `bun run measure`: made-up issues and a way for the UI to print its results.

use std::env;

use fettle_core::{
    issue::{Issue, IssueDetails, StatusCategory},
    store::{Store, StoreError},
};
use serde_json::json;
use tauri::AppHandle;

const ISSUE_COUNT: usize = 5000;

/// A temporary database, so the measurement never touches real issues.
pub fn open_store() -> Result<Store, StoreError> {
    let folder = env::temp_dir().join("fettle-measure");
    let mut store = Store::open(&folder.join("fettle.db"))?;
    store.replace_issues(&(1..=ISSUE_COUNT).map(made_up_issue).collect::<Vec<_>>())?;
    Ok(store)
}

fn made_up_issue(number: usize) -> IssueDetails {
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
            summary: format!("Kettle number {number} does not whistle when the water boils"),
            status: status.into(),
            status_category,
            priority: Some("Medium".into()),
            updated: format!("2026-12-01T{:02}:{:02}:00Z", number / 60 % 24, number % 60)
                .parse()
                .expect("the time is valid"),
        },
        description: Some(json!({ "type": "doc", "content": vec![paragraph; 10] })),
    }
}

#[tauri::command]
pub fn report(app: AppHandle, results: &str) {
    println!("{results}");
    app.exit(0);
}
