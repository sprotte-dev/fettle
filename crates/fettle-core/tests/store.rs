//! Runs the store against a temporary database.

use fettle_core::{
    issue::{Issue, IssueDetails, StatusCategory},
    store::Store,
};
use serde_json::json;
use tempfile::TempDir;

fn issue(id: &str, key: &str, summary: &str, updated: &str) -> IssueDetails {
    IssueDetails {
        issue: Issue {
            id: id.into(),
            key: key.into(),
            summary: summary.into(),
            status: "To Do".into(),
            status_category: StatusCategory::ToDo,
            priority: None,
            updated: updated.parse().unwrap(),
        },
        description: None,
    }
}

fn kettle() -> IssueDetails {
    issue(
        "1",
        "DEMO-1",
        "Kettle does not whistle",
        "2026-12-01T10:00:00Z",
    )
}

fn tea() -> IssueDetails {
    issue("2", "DEMO-2", "Order more tea", "2026-12-02T10:00:00Z")
}

fn open(folder: &TempDir) -> Store {
    Store::open(&folder.path().join("new folder/fettle.db")).unwrap()
}

#[test]
fn keeps_issues_after_closing_and_sorts_them_by_last_update() {
    let folder = TempDir::new().unwrap();
    let mut kettle = kettle();
    kettle.issue.priority = Some("High".into());
    kettle.issue.status_category = StatusCategory::InProgress;
    kettle.description = Some(json!({ "type": "doc", "content": [] }));
    open(&folder)
        .replace_issues(&[kettle.clone(), tea()])
        .unwrap();

    let store = open(&folder);

    assert_eq!(store.issues().unwrap(), [tea().issue, kettle.issue.clone()]);
    assert_eq!(store.issue("1").unwrap(), Some(kettle));
    assert_eq!(store.issue("2").unwrap(), Some(tea()));
    assert_eq!(store.issue("unknown").unwrap(), None);
}

#[test]
fn updates_a_known_issue_even_when_its_key_changed() {
    let folder = TempDir::new().unwrap();
    let mut store = open(&folder);
    store.replace_issues(&[kettle()]).unwrap();
    let mut moved = kettle();
    moved.issue.key = "KITCHEN-7".into();
    moved.issue.status = "Done".into();
    moved.issue.status_category = StatusCategory::Done;
    moved.description = Some(json!({ "type": "doc", "content": [] }));

    store.replace_issues(std::slice::from_ref(&moved)).unwrap();

    assert_eq!(store.issues().unwrap().len(), 1);
    assert_eq!(store.issue("1").unwrap(), Some(moved));
}

#[test]
fn removes_issues_that_are_no_longer_assigned() {
    let folder = TempDir::new().unwrap();
    let mut store = open(&folder);
    store.replace_issues(&[kettle(), tea()]).unwrap();

    store.replace_issues(&[tea()]).unwrap();
    assert_eq!(store.issues().unwrap(), [tea().issue]);

    store.replace_issues(&[]).unwrap();
    assert!(store.issues().unwrap().is_empty());
}
