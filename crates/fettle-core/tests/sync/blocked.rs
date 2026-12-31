//! Changes that do not get through, and what they must not hold up.

use std::time::{Duration, Instant};

use fettle_core::{
    change::{Audience, Changes, DraftField, Edit, NewComment, RejectedChange},
    jira::JiraError,
    sync::{SyncError, Syncer},
};
use serde_json::json;
use tokio::time::{advance, pause, resume, sleep};

use crate::{
    fake_jira::{FakeJira, SAM, Setup, mine, status},
    restart_and_sync,
};

/// Fettle gives a change up after this many attempts.
const ATTEMPTS: usize = 5;

async fn synced(issues: u64) -> (Setup, Syncer) {
    let setup = Setup::with_issues((1..=issues).map(mine).collect()).await;
    let mut syncer = setup.syncer();
    crate::sync(&mut syncer).await;
    (setup, syncer)
}

fn change(setup: &Setup, issue: &str, edit: Edit) {
    setup.store().change(issue, edit).unwrap();
}

fn finish() -> Edit {
    Edit::Status(status("3").into())
}

fn for_customers(text: &str) -> Edit {
    Edit::Comment(NewComment {
        audience: Some(Audience::Customers),
        ..NewComment::from(text)
    })
}

fn changes(setup: &Setup) -> Changes {
    setup.store().changes().unwrap()
}

fn only_rejection(setup: &Setup) -> RejectedChange {
    let mut changes = changes(setup);
    assert_eq!((changes.waiting, changes.rejected.len()), (0, 1));
    changes.rejected.remove(0)
}

#[tokio::test]
async fn a_failing_change_holds_up_neither_other_issues_nor_news() {
    for failing in [408, 500] {
        let (setup, mut syncer) = synced(2).await;
        change(&setup, "1", finish());
        change(&setup, "2", finish());
        setup.change(|jira| {
            jira.failing = Some(("issue/1/transitions", failing));
            jira.issues[1].summary = "Order more tea";
            jira.issues[1].changed = true;
        });

        syncer.sync().await.unwrap();

        assert_eq!(setup.jira().issues[1].status, "3");
        assert_eq!(setup.saved()[1].summary, "Order more tea");
        assert_eq!(changes(&setup).waiting, 1);
        // The user still sees what they have done.
        assert_eq!(setup.saved()[0].status, status("3"));
    }
}

#[tokio::test]
async fn changes_of_the_same_issue_keep_their_order() {
    let (setup, mut syncer) = synced(1).await;
    change(&setup, "1", finish());
    change(&setup, "1", for_customers("Done"));
    setup.change(|jira| jira.failing = Some(("issue/1/transitions", 500)));
    syncer.sync().await.unwrap();
    assert!(setup.jira().issues[0].comments.is_empty());
    assert_eq!(changes(&setup).waiting, 2);

    setup.change(|jira| jira.failing = None);
    restart_and_sync(&setup).await;
    assert_eq!(setup.jira().issues[0].comments.len(), 1);
    assert_eq!(changes(&setup), Changes::default());
}

#[tokio::test]
async fn a_failed_change_waits_before_it_is_tried_again() {
    let (setup, mut syncer) = synced(1).await;
    let path = "/rest/api/3/issue/1/transitions";
    setup.change(|jira| jira.failing = Some(("issue/1/transitions", 500)));
    change(&setup, "1", finish());
    // Other changes and a look at the window start a sync as well.
    for _ in 0..ATTEMPTS {
        syncer.sync().await.unwrap();
    }
    assert_eq!(setup.requests_to(path).await, 1);
    assert_eq!(changes(&setup).waiting, 1);
    let wait = syncer.next_attempt().unwrap() - Instant::now();
    assert!(wait > Duration::from_secs(50) && wait <= Duration::from_secs(60));
}

#[tokio::test]
async fn a_change_that_always_times_out_is_given_up() {
    let (setup, _) = synced(1).await;
    setup.change(|jira| jira.failing = Some(("issue/1/transitions", 408)));
    change(&setup, "1", finish());

    for _ in 1..ATTEMPTS {
        restart_and_sync(&setup).await;
        assert_eq!(changes(&setup).waiting, 1);
    }
    restart_and_sync(&setup).await;

    let rejected = only_rejection(&setup);
    assert!(rejected.rejection.reason.contains("took too long"));
    assert_eq!(setup.saved()[0].status, status("1"));
}

#[tokio::test]
async fn an_outage_uses_up_no_attempts() {
    let (setup, mut syncer) = synced(2).await;
    change(&setup, "1", finish());
    change(&setup, "2", finish());
    setup.change(|jira| jira.fails_after_login = true);
    for _ in 0..=ATTEMPTS {
        assert!(setup.syncer().sync().await.is_err());
    }
    assert_eq!(changes(&setup).waiting, 2);

    // Afterwards, they do not wait any longer.
    assert!(syncer.sync().await.is_err());
    setup.change(|jira| jira.fails_after_login = false);
    syncer.sync().await.unwrap();
    assert_eq!(changes(&setup), Changes::default());
}

#[tokio::test]
async fn many_failing_changes_do_not_delay_the_news_for_long() {
    let (setup, mut syncer) = synced(5).await;
    for issue in ["1", "2", "3", "4", "5"] {
        change(&setup, issue, finish());
    }
    setup.change(|jira| {
        // Only the last one works.
        jira.breaks_below = 5;
        jira.issues[4].summary = "Order more tea";
        jira.issues[4].changed = true;
    });

    syncer.sync().await.unwrap();
    assert_eq!(setup.saved()[4].summary, "Order more tea");
    assert_eq!(setup.jira().issues[4].status, "1");
    // The ones that have failed wait, so it is the turn of the others.
    syncer.sync().await.unwrap();
    assert_eq!(setup.jira().issues[4].status, "3");
    assert_eq!(changes(&setup).waiting, 4);
}

#[tokio::test]
async fn failing_changes_let_others_through_even_if_loading_fails() {
    let (setup, mut syncer) = synced(4).await;
    for issue in ["1", "2", "3", "4"] {
        change(&setup, issue, finish());
    }
    setup.change(|jira| {
        jira.breaks_below = 4;
        jira.fails_to_search = true;
    });
    assert!(syncer.sync().await.is_err());
    // The next try comes when the failed ones may be tried again as well.
    pause();
    advance(Duration::from_secs(120)).await;
    resume();
    assert!(syncer.sync().await.is_err());
    assert_eq!(setup.jira().issues[3].status, "3");
}

#[tokio::test]
async fn an_issue_that_only_a_change_or_draft_needs_does_not_keep_the_news_away() {
    let (setup, _) = synced(3).await;
    change(&setup, "1", finish());
    setup
        .store()
        .save_draft("2", DraftField::Comment, Some(&crate::setup::draft()))
        .unwrap();
    setup.change(|jira| jira.user = Some(SAM));
    restart_and_sync(&setup).await;

    setup.change(|jira| {
        jira.user = None;
        jira.issues[0].assignee = None;
        jira.issues[1].assignee = None;
        jira.breaks_below = 3;
    });
    restart_and_sync(&setup).await;
    assert_eq!(setup.saved_ids(), ["3"]);
    assert_eq!(changes(&setup).waiting, 1);

    // They are back without waiting for the next full sync.
    setup.change(|jira| jira.breaks_below = 0);
    restart_and_sync(&setup).await;
    assert_eq!(setup.saved_ids(), ["2", "3"]);
    assert_eq!(setup.jira().issues[0].status, "3");
}

#[tokio::test]
async fn a_rejected_login_and_a_general_limit_still_stop_everything() {
    for (status_code, is_expected) in [
        (
            401,
            (|e| matches!(e, JiraError::LoginRejected)) as fn(&_) -> bool,
        ),
        (429, |e| matches!(e, JiraError::RateLimited { .. })),
    ] {
        let (setup, mut syncer) = synced(2).await;
        change(&setup, "1", finish());
        change(&setup, "2", finish());
        setup.change(|jira| jira.failing = Some(("issue/1/transitions", status_code)));

        let Err(SyncError::Jira(error)) = syncer.sync().await else {
            panic!("the sync stops");
        };
        assert!(is_expected(&error), "{error:?}");
        assert_eq!(setup.jira().issues[1].status, "1");
        assert_eq!(changes(&setup).waiting, 2);
    }
}

#[tokio::test]
async fn too_many_changes_of_one_issue_only_hold_up_this_issue() {
    let (setup, mut syncer) = synced(2).await;
    change(&setup, "1", finish());
    change(&setup, "2", finish());
    setup.change(|jira| {
        jira.busy = Some((1, 20));
        jira.issues[1].summary = "Order more tea";
        jira.issues[1].changed = true;
    });

    syncer.sync().await.unwrap();

    assert_eq!(setup.jira().issues[1].status, "3");
    assert_eq!(setup.saved()[1].summary, "Order more tea");
    let wait = syncer.next_attempt().unwrap() - Instant::now();
    assert!(wait > Duration::from_secs(15) && wait <= Duration::from_secs(20));

    // This is not the fault of the change, however often it happens.
    for _ in 0..ATTEMPTS {
        restart_and_sync(&setup).await;
    }
    assert_eq!(changes(&setup).waiting, 1);
    setup.change(|jira| jira.busy = None);
    restart_and_sync(&setup).await;
    assert_eq!(setup.jira().issues[0].status, "3");
}

#[tokio::test]
async fn an_immediate_retry_is_never_a_loop() {
    let (setup, mut syncer) = synced(1).await;
    change(&setup, "1", finish());
    setup.change(|jira| jira.busy = Some((1, 0)));
    syncer.sync().await.unwrap();
    assert!(syncer.next_attempt().unwrap() > Instant::now() + Duration::from_secs(2));
}

/// Loses the answer to a comment, and then Jira sends something about the others that Fettle
/// cannot rely on.
async fn comment_without_a_trace(confuse: fn(&mut FakeJira)) -> Setup {
    let (setup, mut syncer) = synced(2).await;
    change(&setup, "1", for_customers("Only once"));
    setup.change(|jira| jira.loses_responses = true);
    syncer.sync().await.unwrap();
    setup.change(|jira| {
        jira.loses_responses = false;
        // Nobody can say whether this was the lost one.
        jira.issues[0].comments.clear();
        confuse(jira);
    });
    change(&setup, "2", finish());
    setup
}

#[tokio::test]
async fn a_comment_that_cannot_be_found_is_kept_for_the_user() {
    for confuse in [
        (|jira| jira.hidden_comments = 1) as fn(&mut FakeJira),
        |jira| {
            let mark = json!([{ "key": "dev.sprotte.fettle", "value": "unreadable" }]);
            let comment =
                json!({ "by": SAM, "body": NewComment::from("Hi").body, "properties": mark });
            jira.issues[0].comments.push(comment);
        },
    ] {
        let setup = comment_without_a_trace(confuse).await;
        let others = setup.jira().issues[0].comments.len();
        for _ in 1..ATTEMPTS {
            assert_eq!(changes(&setup).rejected, []);
            restart_and_sync(&setup).await;
        }
        assert_eq!(setup.jira().issues[1].status, "3");

        let rejected = only_rejection(&setup);
        assert_eq!(rejected.edit, for_customers("Only once"));
        // The window offers no new comment then.
        assert!(rejected.rejection.has_arrived);
        assert!(rejected.rejection.reason.contains("may already be in Jira"));
        restart_and_sync(&setup).await;
        assert_eq!(setup.jira().issues[0].comments.len(), others);

        // Only the user can decide to send it again, and Fettle still looks for it first.
        setup.change(|jira| {
            jira.hidden_comments = 0;
            jira.issues[0].comments.clear();
        });
        setup.store().retry_change(rejected.id).unwrap();
        restart_and_sync(&setup).await;
        assert_eq!(setup.jira().issues[0].comments.len(), 1);
        assert_eq!(changes(&setup), Changes::default());
    }
}

#[tokio::test]
async fn finds_a_comment_despite_an_unreadable_one() {
    let (setup, mut syncer) = synced(1).await;
    change(&setup, "1", for_customers("Only once"));
    setup.change(|jira| jira.loses_responses = true);
    syncer.sync().await.unwrap();
    setup.change(|jira| {
        jira.loses_responses = false;
        let mark = json!([{ "key": "dev.sprotte.fettle", "value": "unreadable" }]);
        let comment = json!({ "by": SAM, "body": NewComment::from("Hi").body, "properties": mark });
        jira.issues[0].comments.push(comment);
    });

    restart_and_sync(&setup).await;

    assert_eq!(changes(&setup), Changes::default());
    assert_eq!(setup.jira().issues[0].comments.len(), 2);
}

#[tokio::test]
async fn a_comment_whose_answers_get_lost_every_time_is_never_offered_as_a_new_one() {
    let (setup, _) = synced(1).await;
    change(&setup, "1", for_customers("Only once"));
    setup.change(|jira| jira.failing = Some(("issue/1/comment", 500)));
    for _ in 0..ATTEMPTS {
        restart_and_sync(&setup).await;
    }
    assert!(only_rejection(&setup).rejection.has_arrived);
}

#[tokio::test]
async fn an_internal_comment_that_someone_has_edited_in_jira_is_not_sent_again() {
    let (setup, _) = synced(1).await;
    let comment = Edit::Comment(NewComment {
        audience: Some(Audience::Team),
        ..NewComment::from("Only once")
    });
    change(&setup, "1", comment);
    setup.change(|jira| jira.formatting_error = Some(500));
    restart_and_sync(&setup).await;
    setup.change(|jira| {
        jira.formatting_error = None;
        jira.issues[0].comments[0]["body"] = NewComment::from("Without the mark").body;
    });
    restart_and_sync(&setup).await;

    let rejected = only_rejection(&setup);
    assert!(rejected.rejection.has_arrived);
    assert_eq!(setup.jira().issues[0].comments.len(), 1);

    // The user has read the warning and wants it anyway.
    setup.store().retry_change(rejected.id).unwrap();
    restart_and_sync(&setup).await;
    assert_eq!(setup.jira().issues[0].comments.len(), 2);
    assert_eq!(changes(&setup), Changes::default());
}

#[tokio::test]
async fn remembers_an_internal_comment_when_the_sync_is_cut_off() {
    let (setup, mut syncer) = synced(1).await;
    let comment = Edit::Comment(NewComment {
        audience: Some(Audience::Team),
        ..NewComment::from("Only once")
    });
    change(&setup, "1", comment);
    setup.change(|jira| jira.hangs_at_formatting = true);
    let is_formatting = async {
        while setup.jira().hangs_at_formatting {
            sleep(Duration::from_millis(5)).await;
        }
    };
    tokio::select! {
        _ = syncer.sync() => panic!("the formatting hangs"),
        () = is_formatting => {}
    }
    setup.change(|jira| {
        jira.issues[0].comments[0]["body"] = NewComment::from("Something else").body;
    });
    restart_and_sync(&setup).await;

    assert!(only_rejection(&setup).rejection.has_arrived);
    assert_eq!(setup.jira().issues[0].comments.len(), 1);
}

#[tokio::test]
async fn success_from_something_else_than_jira_does_not_count() {
    let (setup, mut syncer) = synced(3).await;
    setup.change(|jira| jira.intercepts_changes = Some("<html>Welcome</html>"));
    change(&setup, "1", finish());
    change(&setup, "2", Edit::Assignee(None));
    change(&setup, "3", Edit::Summary("Kettle is silent".into()));
    syncer.sync().await.unwrap();
    assert_eq!(changes(&setup).waiting, 3);

    setup.change(|jira| jira.intercepts_changes = None);
    restart_and_sync(&setup).await;
    let jira = setup.jira();
    assert_eq!(jira.issues[0].status, "3");
    assert_eq!(jira.issues[1].assignee, None);
    assert_eq!(jira.issues[2].fields["summary"], "Kettle is silent");
}

#[tokio::test]
async fn an_unusual_answer_is_fine_when_jira_has_the_change() {
    let (setup, mut syncer) = synced(1).await;
    setup.change(|jira| jira.replaces_answers = true);
    change(&setup, "1", finish());
    change(&setup, "1", Edit::Assignee(None));
    syncer.sync().await.unwrap();
    assert_eq!(changes(&setup), Changes::default());
    assert_eq!(setup.jira().issues[0].version, 2);
}

#[tokio::test]
async fn a_change_that_fails_waits_for_its_own_account() {
    let (setup, mut syncer) = synced(1).await;
    change(&setup, "1", for_customers("Only once"));
    setup.change(|jira| jira.loses_responses = true);
    syncer.sync().await.unwrap();

    setup.change(|jira| {
        jira.loses_responses = false;
        jira.user = Some(SAM);
    });
    restart_and_sync(&setup).await;
    assert_eq!(setup.jira().issues[0].comments.len(), 1);
    setup.change(|jira| jira.user = None);
    restart_and_sync(&setup).await;
    assert_eq!(setup.jira().issues[0].comments.len(), 1);
    assert_eq!(changes(&setup), Changes::default());
}
