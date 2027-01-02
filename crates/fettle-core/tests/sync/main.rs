//! Syncs with a simulated Jira whose issues change between the syncs.

mod blocked;
mod changes;
mod create;
mod fake_jira;
mod fields;
mod files;
mod filters;
mod flagging;
mod inbox;
mod list_fields;
mod lists;
mod own_comments;
mod releases;
mod setup;
mod several;
mod status;
#[path = "../vault/mod.rs"]
mod vault;
mod watching;

use fake_jira::{FakeIssue, FakeJira, SAM, Setup, mine};
use fettle_core::{
    jira::JiraError,
    list::ListId,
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

fn stale_search(jira: &mut FakeJira) {
    let mut outdated = jira.issues.clone();
    for issue in &mut outdated {
        issue.changed = true;
    }
    jira.outdated = Some(outdated);
}

async fn sync(syncer: &mut Syncer) -> Changed {
    syncer.begin_round();
    syncer.sync().await.unwrap();
    syncer.take_changed()
}

/// A change that did not get through waits for a while. After a restart, Fettle tries it at once.
async fn restart_and_sync(setup: &Setup) {
    setup.syncer().sync().await.unwrap();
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
async fn loads_team_issues_from_both_current_sprints() {
    let setup = Setup::new(FakeJira {
        issues: vec![
            FakeIssue {
                sprint: Some(7),
                ..mine(1)
            },
            FakeIssue {
                sprint: Some(8),
                ..mine(2)
            },
            in_sprint(3, 7),
            in_sprint(4, 8),
            in_sprint(5, 70),
        ],
        active_sprints: vec![7, 8, 70],
        has_sprint_field: true,
        ..Default::default()
    })
    .await;

    setup.syncer().sync().await.unwrap();

    assert_eq!(setup.saved_ids(), ["1", "2", "3", "4"]);
    assert!(setup.saved().iter().all(|issue| issue.in_sprint));
}

#[tokio::test]
async fn loads_full_issues_beyond_the_first_search_page() {
    let setup = Setup::with_issues((1..=101).map(mine).collect()).await;

    setup.syncer().sync().await.unwrap();

    assert_eq!(setup.saved_ids().len(), 101);
    assert_eq!(setup.jira().full_searches, ["assignee = currentUser()"; 2]);
}

#[tokio::test]
async fn starts_over_for_another_account() {
    let setup = Setup::with_issues(vec![mine(1)]).await;
    let mut syncer = setup.syncer();
    syncer.sync().await.unwrap();
    syncer.sync().await.unwrap();
    assert_eq!(syncer.take_left_account(), None);
    let first = setup.store().sync_state().unwrap().unwrap();

    setup.change(|jira| {
        jira.user = Some(SAM);
        jira.issues = vec![mine(3), lists::someone_elses(2)];
    });
    let mut syncer = setup.syncer();
    syncer.sync().await.unwrap();

    assert_eq!(setup.jira().full_searches, ["assignee = currentUser()"]);
    let second = setup.store().sync_state().unwrap().unwrap();
    assert_eq!(second.user.id, SAM);
    assert_ne!(second.account, first.account);
    assert_eq!(syncer.take_left_account(), Some(first.account));
    assert_eq!(syncer.take_left_account(), None);
    assert_eq!(setup.saved_ids(), ["2"]);
    assert_eq!(lists::ids(&setup, &ListId::Mine), ["2"]);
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

async fn rejoining_sprint() -> (Setup, Syncer) {
    use fettle_core::change::DraftField;

    let setup = Setup::new(FakeJira {
        issues: vec![
            FakeIssue {
                sprint: Some(7),
                ..mine(1)
            },
            in_sprint(2, 7),
        ],
        active_sprints: vec![7],
        has_sprint_field: true,
        ..Default::default()
    })
    .await;
    let mut syncer = setup.syncer();
    sync(&mut syncer).await;
    let draft = crate::setup::draft();
    setup
        .store()
        .save_draft("2", DraftField::Comment, Some(&draft))
        .unwrap();
    setup.change(|jira| jira.active_sprints.clear());
    sync(&mut syncer).await;
    let saved = setup.details("2");
    assert_eq!(saved.details_from, Some(saved.issue.updated));
    assert!(!saved.issue.in_sprint);

    // The edit is already older than the overlap when the next sprint starts.
    setup.change(|jira| {
        jira.issues[1].summary = "Edited while outside the sprint";
        jira.issues[1].version += 1;
        jira.active_sprints.push(7);
    });
    (setup, syncer)
}

#[tokio::test]
async fn a_draft_keeps_old_details_until_the_issue_rejoins_the_sprint() {
    let (setup, mut syncer) = rejoining_sprint().await;
    sync(&mut syncer).await;
    let refreshed = setup.details("2");
    assert_eq!(refreshed.issue.summary, "Edited while outside the sprint");
    assert_eq!(refreshed.details_from, Some(refreshed.issue.updated));
    assert!(refreshed.issue.in_sprint);
}

#[tokio::test]
async fn a_sprint_id_alone_does_not_make_old_details_current() {
    let (setup, mut syncer) = rejoining_sprint().await;
    setup.change(|jira| {
        jira.missing_details = Some(2);
        jira.failing = Some(("issue/2", 403));
    });
    sync(&mut syncer).await;
    assert!(!setup.details("2").issue.in_sprint);

    // The issue is available directly again, but the search still omits its details.
    setup.change(|jira| jira.failing = None);
    sync(&mut syncer).await;
    let refreshed = setup.details("2");
    assert_eq!(refreshed.issue.summary, "Edited while outside the sprint");
    assert!(refreshed.issue.in_sprint);
}
