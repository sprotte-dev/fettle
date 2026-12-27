//! Changes made in Fettle on their way to a simulated Jira.

use fettle_core::{
    change::{Changes, Edit},
    issue::Issue,
    sync::Syncer,
};

use crate::fake_jira::{ME, SAM, Setup, mine, sam, status};

/// Two saved issues of the user.
async fn synced() -> (Setup, Syncer) {
    let setup = Setup::with_issues(vec![mine(1), mine(2)]).await;
    let mut syncer = setup.syncer();
    syncer.sync().await.unwrap();
    (setup, syncer)
}

fn change(setup: &Setup, edit: Edit) {
    setup.store().change("1", edit).unwrap();
}

fn comment(text: &str) -> Edit {
    Edit::Comment(text.into())
}

fn changes(setup: &Setup) -> Changes {
    setup.store().changes().unwrap()
}

/// The only rejected change: its reason and whether someone else was faster.
fn rejection(setup: &Setup) -> (String, bool) {
    let changes = changes(setup);
    assert_eq!(changes.waiting, 0);
    let [rejected] = &changes.rejected[..] else {
        panic!("one change is rejected: {changes:?}");
    };
    (
        rejected.rejection.reason.clone(),
        rejected.rejection.is_conflict,
    )
}

fn first(setup: &Setup) -> Issue {
    setup.saved().remove(0)
}

#[tokio::test]
async fn an_offline_change_shows_at_once_survives_a_restart_and_reaches_jira_later() {
    let (setup, mut syncer) = synced().await;
    setup.change(|jira| jira.fails_after_login = true);

    change(&setup, Edit::Status(status("3")));
    change(&setup, Edit::Assignee(Some(sam())));
    change(&setup, comment("Please take over.\nThanks"));

    // Every call opens the database again, like a restart.
    assert!(syncer.sync().await.is_err());
    assert_eq!(first(&setup).status, status("3"));
    assert_eq!(first(&setup).assignee, Some(sam()));
    assert!(!first(&setup).is_mine);
    let details = setup.details("1");
    assert!(details.comments[0].is_waiting);
    assert_eq!(details.comment_count, 1);
    assert_eq!(changes(&setup).waiting, 3);

    setup.change(|jira| jira.fails_after_login = false);
    assert!(setup.syncer().sync().await.unwrap());

    let jira = setup.jira();
    assert_eq!(jira.issues[0].status, "3");
    assert_eq!(jira.issues[0].assignee.as_deref(), Some(SAM));
    assert_eq!(jira.issues[0].comments.len(), 1);
    assert_eq!(changes(&setup), Changes::default());
}

#[tokio::test]
async fn a_sent_change_stays_visible_while_the_search_lags_behind() {
    let (setup, mut syncer) = synced().await;
    setup.change(|jira| {
        jira.outdated = Some(jira.issues.clone());
        for issue in jira.outdated.iter_mut().flatten() {
            issue.changed = true;
        }
    });

    change(&setup, Edit::Status(status("2")));
    change(&setup, comment("On it"));
    syncer.sync().await.unwrap();

    assert_eq!(first(&setup).status, status("2"));
    let details = setup.details("1");
    assert_eq!(details.comments.len(), 1);
    assert!(!details.comments[0].is_waiting);
}

#[tokio::test]
async fn a_lost_response_does_not_repeat_the_change() {
    let (setup, mut syncer) = synced().await;
    // The same text twice makes two comments.
    change(&setup, comment("Only once"));
    syncer.sync().await.unwrap();
    for edit in [
        comment("Only once"),
        Edit::Status(status("2")),
        Edit::Assignee(None),
    ] {
        change(&setup, edit);
        setup.change(|jira| jira.loses_responses = true);
        assert!(syncer.sync().await.is_err());
        assert_eq!(changes(&setup).waiting, 1);
        setup.change(|jira| jira.loses_responses = false);
        syncer.sync().await.unwrap();
        assert_eq!(changes(&setup), Changes::default());
    }

    let jira = setup.jira();
    assert_eq!(jira.issues[0].comments.len(), 2);
    assert_eq!(jira.issues[0].status, "2");
    assert_eq!(jira.issues[0].assignee, None);
}

#[tokio::test]
async fn a_refused_change_is_undone_and_explained() {
    let (setup, mut syncer) = synced().await;
    setup.change(|jira| jira.refusal = Some("Close the subtasks first."));

    change(&setup, Edit::Status(status("3")));
    syncer.sync().await.unwrap();

    assert_eq!(first(&setup).status, status("1"));
    let expected = ("Close the subtasks first.".to_owned(), false);
    assert_eq!(rejection(&setup), expected);

    setup.change(|jira| jira.refusal = None);
    let id = changes(&setup).rejected[0].id;
    setup.store().retry_change(id).unwrap();
    assert_eq!(first(&setup).status, status("3"));
    syncer.sync().await.unwrap();
    assert_eq!(setup.jira().issues[0].status, "3");
    assert_eq!(changes(&setup), Changes::default());
}

#[tokio::test]
async fn someone_elses_change_of_the_same_field_wins() {
    let (setup, mut syncer) = synced().await;
    change(&setup, Edit::Status(status("3")));
    change(&setup, Edit::Assignee(None));
    setup.change(|jira| jira.issues[0].status = "2".into());

    syncer.sync().await.unwrap();

    assert_eq!(first(&setup).status, status("2"));
    let reason = "Someone else changed the status to In Progress.".to_owned();
    assert_eq!(rejection(&setup), (reason, true));
    // The other field has no conflict.
    assert_eq!(setup.jira().issues[0].assignee, None);

    // Trying again is a decision to replace the other change.
    let id = changes(&setup).rejected[0].id;
    setup.change(|jira| jira.issues[0].assignee = Some(ME.into()));
    syncer.sync().await.unwrap();
    setup.store().retry_change(id).unwrap();
    syncer.sync().await.unwrap();
    assert_eq!(setup.jira().issues[0].status, "3");
}

#[tokio::test]
async fn the_same_change_by_someone_else_is_no_conflict() {
    let (setup, mut syncer) = synced().await;
    change(&setup, Edit::Status(status("3")));
    setup.change(|jira| jira.issues[0].status = "3".into());

    syncer.sync().await.unwrap();

    assert_eq!(changes(&setup), Changes::default());
    assert_eq!(first(&setup).status, status("3"));
}

#[tokio::test]
async fn only_the_latest_of_several_unsent_changes_counts() {
    let (setup, mut syncer) = synced().await;
    change(&setup, Edit::Status(status("2")));
    change(&setup, Edit::Status(status("3")));
    assert_eq!(changes(&setup).waiting, 1);

    // Going back to what Jira has leaves nothing to send.
    let way_back = setup.details("1").transitions;
    assert!(
        way_back
            .iter()
            .any(|transition| transition.to == status("1"))
    );
    change(&setup, Edit::Status(status("1")));
    assert_eq!(changes(&setup), Changes::default());

    // After a lost response, the first change may be in Jira already.
    change(&setup, Edit::Status(status("2")));
    setup.change(|jira| jira.loses_responses = true);
    assert!(syncer.sync().await.is_err());
    change(&setup, Edit::Status(status("1")));
    setup.change(|jira| jira.loses_responses = false);
    syncer.sync().await.unwrap();
    assert_eq!(setup.jira().issues[0].status, "1");
    assert_eq!(changes(&setup), Changes::default());
}

#[tokio::test]
async fn a_change_never_reaches_another_account() {
    let (setup, _) = synced().await;
    change(&setup, comment("For the first Jira"));

    setup.change(|jira| jira.user = Some(SAM));
    setup.syncer().sync().await.unwrap();
    assert_eq!(setup.jira().issues[0].comments.len(), 0);
    assert_eq!(changes(&setup), Changes::default());

    setup.change(|jira| jira.user = None);
    setup.syncer().sync().await.unwrap();
    assert_eq!(setup.jira().issues[0].comments.len(), 1);
}

#[tokio::test]
async fn a_change_of_a_deleted_issue_is_rejected() {
    let (setup, mut syncer) = synced().await;
    change(&setup, comment("Too late"));
    setup.change(|jira| {
        jira.issues.remove(0);
    });

    syncer.sync().await.unwrap();

    assert_eq!(
        rejection(&setup),
        ("Issue does not exist".to_owned(), false)
    );
    let id = changes(&setup).rejected[0].id;
    setup.store().discard_change(id).unwrap();
    assert_eq!(changes(&setup), Changes::default());
}

#[tokio::test]
async fn offers_people_offline_with_the_user_first() {
    let (setup, mut syncer) = synced().await;
    syncer.load_people().await.unwrap();

    let people = setup.store().assignable_people("1").unwrap();

    let names: Vec<_> = people.iter().map(|person| &person.name).collect();
    assert_eq!(names, ["Demo Person", "Sam Potter"]);
}

#[tokio::test]
async fn trying_a_comment_again_does_not_repeat_it() {
    let (setup, mut syncer) = synced().await;
    change(&setup, comment("Only once"));
    setup.change(|jira| jira.loses_responses = true);
    assert!(syncer.sync().await.is_err());

    // Without access, Fettle cannot find out that the comment has arrived.
    let hidden = setup.jira().issues.remove(0);
    syncer.sync().await.unwrap();
    let id = changes(&setup).rejected[0].id;
    setup.change(|jira| {
        jira.loses_responses = false;
        jira.issues.insert(0, hidden);
    });
    setup.store().retry_change(id).unwrap();
    syncer.sync().await.unwrap();

    assert_eq!(setup.jira().issues[0].comments.len(), 1);
    assert_eq!(changes(&setup), Changes::default());
}

#[tokio::test]
async fn a_change_that_always_fails_does_not_block_the_others_forever() {
    let (setup, mut syncer) = synced().await;
    setup.change(|jira| jira.breaks_at = Some(1));
    change(&setup, Edit::Status(status("3")));
    setup
        .store()
        .change("2", Edit::Status(status("3")))
        .unwrap();

    let mut failures = 0;
    while syncer.sync().await.is_err() {
        failures += 1;
    }

    assert_eq!(failures, 5);
    assert_eq!(setup.jira().issues[1].status, "3");
    assert!(rejection(&setup).0.contains("HTTP 500"));
}

#[tokio::test]
async fn a_newer_choice_survives_the_rejection_of_an_older_one() {
    let (setup, mut syncer) = synced().await;
    setup.change(|jira| jira.breaks_at = Some(1));
    change(&setup, Edit::Status(status("2")));
    assert!(syncer.sync().await.is_err());
    change(&setup, Edit::Status(status("3")));

    setup.change(|jira| {
        jira.breaks_at = None;
        jira.forbidden_status = Some("2");
    });
    syncer.sync().await.unwrap();

    assert_eq!(setup.jira().issues[0].status, "3");
    assert_eq!(changes(&setup), Changes::default());
}
