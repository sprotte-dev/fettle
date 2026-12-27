//! Runs the store against a temporary database.

use fettle_core::{
    issue::{Comment, Issue, IssueDetails, Person, Status, StatusCategory},
    store::{Store, SyncState, Update},
};
use serde_json::json;
use tempfile::TempDir;

fn issue(id: &str, key: &str, summary: &str, updated: &str) -> IssueDetails {
    IssueDetails {
        issue: Issue {
            id: id.into(),
            key: key.into(),
            summary: summary.into(),
            status: status("To Do", StatusCategory::ToDo),
            priority: None,
            assignee: Some(me()),
            updated: updated.parse().unwrap(),
            is_mine: true,
            in_sprint: false,
        },
        description: None,
        transitions: Vec::new(),
        comments: Vec::new(),
        comment_count: 0,
    }
}

fn status(name: &str, category: StatusCategory) -> Status {
    Status {
        id: name.into(),
        name: name.into(),
        category,
    }
}

fn me() -> Person {
    Person {
        id: "me".into(),
        name: "Demo Person".into(),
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

/// The result of a sync that found only these issues, all assigned to the user.
fn update(issues: &[IssueDetails]) -> Update {
    Update {
        issues: issues.to_vec(),
        mine: issues
            .iter()
            .map(|details| details.issue.id.clone())
            .collect(),
        in_sprint: Vec::new(),
        state: SyncState {
            account: "demo".into(),
            site: "https://example.atlassian.net".into(),
            user: me(),
            synced: "2026-12-27T10:00:00Z".parse().unwrap(),
            fully_synced: "2026-12-27T09:00:00Z".parse().unwrap(),
        },
    }
}

#[test]
fn keeps_everything_after_closing_and_sorts_issues_by_last_update() {
    let folder = TempDir::new().unwrap();
    let mut kettle = kettle();
    kettle.issue.priority = Some("High".into());
    kettle.issue.assignee = None;
    kettle.issue.is_mine = false;
    kettle.issue.status.category = StatusCategory::InProgress;
    kettle.comment_count = 21;
    kettle.comments.push(Comment {
        id: "7".into(),
        author: None,
        created: "2026-12-01T10:00:00Z".parse().unwrap(),
        body: json!({ "type": "doc", "content": [] }),
        is_waiting: false,
    });
    kettle.description = Some(json!({ "type": "doc", "content": [] }));
    let update = update(&[kettle.clone(), tea()]);
    open(&folder).apply(&update).unwrap();

    let store = open(&folder);

    assert_eq!(store.issues().unwrap(), [tea().issue, kettle.issue.clone()]);
    assert_eq!(store.issue("1").unwrap(), Some(kettle));
    assert_eq!(store.issue("2").unwrap(), Some(tea()));
    assert_eq!(store.issue("unknown").unwrap(), None);
    assert_eq!(store.sync_state().unwrap(), Some(update.state));
}

#[test]
fn updates_a_known_issue_even_when_its_key_changed() {
    let folder = TempDir::new().unwrap();
    let mut store = open(&folder);
    store.apply(&update(&[kettle()])).unwrap();
    let mut moved = kettle();
    moved.issue.key = "KITCHEN-7".into();
    moved.issue.status = status("Done", StatusCategory::Done);
    moved.description = Some(json!({ "type": "doc", "content": [] }));

    store.apply(&update(std::slice::from_ref(&moved))).unwrap();

    assert_eq!(store.issues().unwrap().len(), 1);
    assert_eq!(store.issue("1").unwrap(), Some(moved));
    assert_eq!(
        store.issue_url("1").unwrap(),
        "https://example.atlassian.net/browse/KITCHEN-7"
    );
}

#[test]
fn reports_only_visible_changes() {
    let folder = TempDir::new().unwrap();
    let mut store = open(&folder);
    let mut same = update(&[kettle(), tea()]);
    assert!(store.apply(&same).unwrap());

    same.state.synced = "2026-12-27T10:01:00Z".parse().unwrap();
    assert!(!store.apply(&same).unwrap());

    let mut description_changed = kettle();
    description_changed.description = Some(json!({ "type": "doc", "content": [] }));
    assert!(store.apply(&update(&[description_changed, tea()])).unwrap());

    assert!(store.apply(&update(&[tea()])).unwrap());
}
