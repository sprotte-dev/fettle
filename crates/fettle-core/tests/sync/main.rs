//! Syncs with a simulated Jira whose issues change between the syncs.

mod changes;
mod create;
mod fake_jira;
mod files;
mod filters;
mod inbox;
mod lists;
mod setup;

use fake_jira::{FakeIssue, FakeJira, SAM, Setup, mine};
use fettle_core::{
    jira::JiraError,
    store::Changed,
    sync::{SyncError, Syncer},
};

fn in_sprint(id: u64, sprint: u64) -> FakeIssue {
    FakeIssue {
        assignee: Some(SAM.into()),
        sprint: Some(sprint),
        ..mine(id)
    }
}

/// Returns what is different after a whole round.
async fn sync(syncer: &mut Syncer) -> Changed {
    syncer.begin_round();
    syncer.sync().await.unwrap();
    syncer.take_changed()
}

#[tokio::test]
async fn loads_only_changed_issues_after_the_first_sync() {
    let setup = Setup::with_issues(vec![mine(1), mine(2)]).await;
    let mut syncer = setup.syncer();
    assert!(!sync(&mut syncer).await.is_empty());

    setup.change(|jira| {
        jira.issues[1].summary = "Order more tea";
        jira.issues[1].changed = true;
    });
    assert!(!sync(&mut syncer).await.is_empty());

    assert_eq!(setup.saved()[1].summary, "Order more tea");
    assert_eq!(
        setup.jira().full_searches,
        ["assignee = currentUser() AND updated >= -5m"]
    );
    assert!(sync(&mut syncer).await.is_empty());
}

#[tokio::test]
async fn removes_deleted_and_reassigned_issues() {
    let setup = Setup::with_issues(vec![mine(1), mine(2), mine(3)]).await;
    let mut syncer = setup.syncer();
    sync(&mut syncer).await;

    setup.change(|jira| {
        jira.issues[1].assignee = None;
        jira.issues.remove(0);
    });

    assert!(!sync(&mut syncer).await.is_empty());
    assert_eq!(setup.saved_ids(), ["3"]);
}

#[tokio::test]
async fn follows_the_current_sprint_from_start_to_end() {
    let setup = Setup::new(FakeJira {
        issues: vec![
            FakeIssue {
                sprint: Some(7),
                ..mine(1)
            },
            in_sprint(2, 7),
            // Another team's sprint, without an issue of the user.
            in_sprint(3, 8),
        ],
        active_sprints: vec![8],
        has_sprint_field: true,
        ..Default::default()
    })
    .await;
    let mut syncer = setup.syncer();
    sync(&mut syncer).await;
    assert_eq!(setup.saved_ids(), ["1"]);
    assert!(!setup.saved()[0].in_sprint);

    setup.change(|jira| jira.active_sprints.push(7));
    assert!(!sync(&mut syncer).await.is_empty());
    let flags: Vec<_> = setup
        .saved()
        .into_iter()
        .map(|issue| (issue.id, issue.is_mine, issue.in_sprint))
        .collect();
    assert_eq!(flags, [("1".into(), true, true), ("2".into(), false, true)]);

    setup.change(|jira| jira.active_sprints = vec![8]);
    assert!(!sync(&mut syncer).await.is_empty());
    assert_eq!(setup.saved_ids(), ["1"]);
    assert!(!setup.saved()[0].in_sprint);
}

#[tokio::test]
async fn starts_over_for_another_account() {
    let setup = Setup::with_issues(vec![mine(1)]).await;
    setup.syncer().sync().await.unwrap();

    setup.change(|jira| {
        jira.user = Some(SAM);
        jira.issues = vec![mine(1), mine(2)];
    });
    setup.syncer().sync().await.unwrap();

    assert_eq!(setup.jira().full_searches, ["assignee = currentUser()"]);
    assert_eq!(setup.saved_ids(), ["1", "2"]);
}

#[tokio::test]
async fn a_failed_sync_changes_nothing() {
    let setup = Setup::with_issues(vec![mine(1)]).await;
    let mut syncer = setup.syncer();
    sync(&mut syncer).await;
    let last_sync = syncer.last_sync().unwrap();

    setup.change(|jira| {
        jira.issues.clear();
        jira.fails_after_login = true;
    });
    let error = syncer.sync().await.unwrap_err();

    assert!(matches!(
        error,
        SyncError::Jira(JiraError::RequestFailed { status: 503, .. })
    ));
    assert_eq!(setup.saved_ids(), ["1"]);
    assert_eq!(syncer.last_sync().unwrap(), last_sync);
}
