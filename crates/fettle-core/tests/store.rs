//! Runs the store against a temporary database.

use fettle_core::{issue::Issue, store::Store};
use tempfile::TempDir;

fn issue(id: &str, key: &str, summary: &str, updated: &str) -> Issue {
    Issue {
        id: id.into(),
        key: key.into(),
        summary: summary.into(),
        status: "To Do".into(),
        priority: None,
        updated: updated.parse().unwrap(),
    }
}

fn kettle() -> Issue {
    issue(
        "1",
        "DEMO-1",
        "Kettle does not whistle",
        "2026-12-01T10:00:00Z",
    )
}

fn tea() -> Issue {
    issue("2", "DEMO-2", "Order more tea", "2026-12-02T10:00:00Z")
}

fn open(folder: &TempDir) -> Store {
    Store::open(&folder.path().join("new folder/fettle.db")).unwrap()
}

#[test]
fn keeps_issues_after_closing_and_sorts_them_by_last_update() {
    let folder = TempDir::new().unwrap();
    let high_priority = Issue {
        priority: Some("High".into()),
        ..kettle()
    };
    open(&folder)
        .replace_issues(&[high_priority.clone(), tea()])
        .unwrap();

    assert_eq!(open(&folder).issues().unwrap(), [tea(), high_priority]);
}

#[test]
fn updates_a_known_issue_even_when_its_key_changed() {
    let folder = TempDir::new().unwrap();
    let mut store = open(&folder);
    store.replace_issues(&[kettle()]).unwrap();
    let moved = Issue {
        key: "KITCHEN-7".into(),
        status: "Done".into(),
        ..kettle()
    };

    store.replace_issues(std::slice::from_ref(&moved)).unwrap();

    assert_eq!(store.issues().unwrap(), [moved]);
}

#[test]
fn removes_issues_that_are_no_longer_assigned() {
    let folder = TempDir::new().unwrap();
    let mut store = open(&folder);
    store.replace_issues(&[kettle(), tea()]).unwrap();

    store.replace_issues(&[tea()]).unwrap();
    assert_eq!(store.issues().unwrap(), [tea()]);

    store.replace_issues(&[]).unwrap();
    assert!(store.issues().unwrap().is_empty());
}
