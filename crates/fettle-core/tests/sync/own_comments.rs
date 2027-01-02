//! What the user changes about comments that Jira has already.

use fettle_core::{
    change::{Audience, CommentText, Edit, NewComment, RejectedChange},
    issue::{CommentRights, Deletable},
    store::StoreError,
    sync::Syncer,
};
use serde_json::{Value, json};

use crate::{
    fake_jira::{Setup, mine},
    restart_and_sync,
};

fn body(text: &str) -> Value {
    NewComment::from(text).body
}

/// `None` stands for a deleted comment.
fn text(id: &str, text: Option<&str>) -> Edit {
    Edit::CommentText(CommentText {
        id: id.into(),
        body: text.map(body),
        is_internal: id == "c0",
    })
}

/// DEMO-1 of a service project with "Tea" for the team and "Milk" for the customers.
async fn with_comments() -> (Setup, Syncer) {
    let setup = Setup::with_issues(vec![mine(1)]).await;
    setup.change(|jira| jira.has_customers = true);
    let mut syncer = setup.syncer();
    syncer.sync().await.unwrap();
    for (text, audience) in [("Tea", Audience::Team), ("Milk", Audience::Customers)] {
        let comment = NewComment {
            audience: Some(audience),
            ..NewComment::from(text)
        };
        setup.store().change("1", Edit::Comment(comment)).unwrap();
    }
    syncer.sync().await.unwrap();
    (setup, syncer)
}

/// The user has seen `before` when they began.
fn change(setup: &Setup, id: &str, before: &str, new: Option<&str>) {
    let before = Some(text(id, Some(before)));
    setup
        .store()
        .change_from("1", text(id, new), before)
        .unwrap();
}

fn in_jira(setup: &Setup) -> Vec<Value> {
    let comments = &setup.jira().issues[0].comments;
    comments
        .iter()
        .map(|comment| comment["body"].clone())
        .collect()
}

fn shown(setup: &Setup) -> Vec<Value> {
    let details = setup.details("1");
    assert_eq!(details.comment_count as usize, details.comments.len());
    details
        .comments
        .into_iter()
        .map(|comment| comment.body)
        .collect()
}

fn rejected(setup: &Setup) -> RejectedChange {
    let mut changes = setup.store().changes().unwrap();
    assert_eq!((changes.waiting, changes.rejected.len()), (0, 1));
    changes.rejected.remove(0)
}

fn waiting(setup: &Setup) -> usize {
    let changes = setup.store().changes().unwrap();
    assert_eq!(changes.rejected, []);
    changes.waiting
}

#[tokio::test]
async fn an_edit_shows_at_once_and_changes_nothing_but_the_text() {
    let (setup, mut syncer) = with_comments().await;
    let before = setup.jira().issues[0].comments.clone();
    change(&setup, "c0", "Tea", Some("Green tea"));
    change(&setup, "c1", "Milk", None);

    assert_eq!(shown(&setup), [body("Green tea")]);
    assert!(setup.details("1").comments[0].is_internal);
    // The window has older comments of its own, and has to know what happens to them.
    assert_eq!(setup.details("1").own_comments.edits.len(), 2);

    syncer.sync().await.unwrap();

    assert_eq!(waiting(&setup), 0);
    assert_eq!(shown(&setup), [body("Green tea")]);
    assert_eq!(setup.details("1").own_comments.edits, []);
    assert_eq!(in_jira(&setup), [body("Green tea")]);
    let after = &setup.jira().issues[0].comments;
    // Who can see it, and the mark of Fettle.
    assert_eq!(after[0]["properties"], before[0]["properties"]);
}

#[tokio::test]
async fn nothing_is_left_to_send_after_an_undo() {
    let (setup, _) = with_comments().await;
    change(&setup, "c0", "Tea", Some("Green tea"));
    change(&setup, "c0", "Green tea", Some("Tea"));
    assert_eq!(waiting(&setup), 0);
}

#[tokio::test]
async fn asks_before_it_replaces_or_deletes_what_someone_else_has_written() {
    for new in [Some("Green tea"), None] {
        let (setup, mut syncer) = with_comments().await;
        change(&setup, "c0", "Tea", new);
        setup.change(|jira| {
            jira.issues[0].comments[0]["body"] = body("Black tea");
            jira.issues[0].changed = true;
        });
        syncer.sync().await.unwrap();

        let change = rejected(&setup);
        assert!(change.rejection.is_conflict);
        assert_eq!(change.rejection.reason, "Someone else changed the comment.");
        assert_eq!(change.edit, text("c0", new));
        assert_eq!(in_jira(&setup), [body("Black tea"), body("Milk")]);
        assert_eq!(shown(&setup), [body("Black tea"), body("Milk")]);

        // "Change anyway" only counts for what the user was told about.
        setup.store().retry_change(change.id).unwrap();
        setup.change(|jira| jira.issues[0].comments[0]["body"] = body("White tea"));
        syncer.sync().await.unwrap();
        let change = rejected(&setup);
        assert_eq!(
            change.rejection.in_jira.as_deref(),
            Some(&text("c0", Some("White tea")))
        );

        setup.store().retry_change(change.id).unwrap();
        syncer.sync().await.unwrap();
        assert_eq!(waiting(&setup), 0);
        let expected = new.into_iter().chain(["Milk"]).map(body);
        assert_eq!(in_jira(&setup), expected.collect::<Vec<_>>());
    }
}

#[tokio::test]
async fn asks_before_a_text_for_the_team_goes_into_a_public_comment() {
    let (setup, mut syncer) = with_comments().await;
    change(&setup, "c0", "Tea", Some("Secret tea"));
    setup.change(|jira| jira.issues[0].comments[0]["properties"] = json!([]));
    syncer.sync().await.unwrap();

    let change = rejected(&setup);
    let reason = "Customers can read this comment now.";
    assert_eq!(change.rejection.reason, reason);
    assert_eq!(in_jira(&setup), [body("Tea"), body("Milk")]);

    setup.store().retry_change(change.id).unwrap();
    syncer.sync().await.unwrap();
    assert_eq!(waiting(&setup), 0);
    assert_eq!(in_jira(&setup), [body("Secret tea"), body("Milk")]);
    // The user knows that customers read it, and does not take it away from them.
    assert!(!setup.details("1").comments[0].is_internal);
}

#[tokio::test]
async fn a_text_for_the_team_stays_internal_when_someone_publishes_the_comment_meanwhile() {
    let (setup, mut syncer) = with_comments().await;
    change(&setup, "c0", "Tea", Some("Secret tea"));
    change(&setup, "c1", "Milk", Some("Oat milk"));
    setup.change(|jira| jira.publishes_before_edits = true);
    syncer.sync().await.unwrap();

    assert_eq!(waiting(&setup), 0);
    assert_eq!(in_jira(&setup), [body("Secret tea"), body("Oat milk")]);
    let comments = setup.details("1").comments;
    let is_internal: Vec<_> = comments.iter().map(|comment| comment.is_internal).collect();
    assert_eq!(is_internal, [true, false]);
}

#[tokio::test]
async fn asks_as_well_when_a_text_for_the_team_replaces_a_public_one() {
    const REASON: &str = "Customers can read this comment now.";
    let public = |words: &str| {
        Edit::CommentText(CommentText {
            id: "c0".into(),
            body: Some(body(words)),
            is_internal: false,
        })
    };
    // In the queue it can also be the other way round.
    let (setup, mut syncer) = with_comments().await;
    change(&setup, "c0", "Tea", Some("Secret tea"));
    setup.change(|jira| jira.issues[0].comments[0]["properties"] = json!([]));
    setup
        .store()
        .change_from("1", public("Very secret tea"), Some(public("Secret tea")))
        .unwrap();
    syncer.sync().await.unwrap();
    assert_eq!(rejected(&setup).rejection.reason, REASON);
    assert_eq!(in_jira(&setup), [body("Tea"), body("Milk")]);

    for tries_again in [true, false] {
        let (setup, mut syncer) = with_comments().await;
        change(&setup, "c0", "Tea", Some("Secret tea"));
        setup.change(|jira| jira.refusal = Some("Not allowed"));
        syncer.sync().await.unwrap();
        let refused = rejected(&setup);
        setup.change(|jira| {
            jira.refusal = None;
            jira.issues[0].comments[0]["properties"] = json!([]);
        });
        let mut store = setup.store();
        store
            .change_from("1", public("Green tea"), Some(public("Tea")))
            .unwrap();

        if tries_again {
            // The newer text has to arrive first.
            let again = store.retry_change(refused.id);
            assert!(matches!(again, Err(StoreError::TextWaiting)));
            syncer.sync().await.unwrap();
            assert_eq!(in_jira(&setup), [body("Green tea"), body("Milk")]);
            store.retry_change(refused.id).unwrap();
        } else {
            // "Edit" makes it a draft, and the comment is public by now.
            store.discard_change(refused.id).unwrap();
            let seen = Some(text("c0", Some("Tea")));
            store.change_from("1", public("Secret tea"), seen).unwrap();
        }
        syncer.sync().await.unwrap();

        assert!(rejected(&setup).rejection.reason.ends_with(REASON));
        let newer = if tries_again { "Green tea" } else { "Tea" };
        assert_eq!(in_jira(&setup), [body(newer), body("Milk")]);
    }
}

#[tokio::test]
async fn keeps_the_text_for_a_comment_that_someone_else_has_deleted() {
    let (setup, mut syncer) = with_comments().await;
    change(&setup, "c0", "Tea", Some("Green tea"));
    setup.change(|jira| {
        jira.issues[0].delete_comment(0);
        jira.issues[0].changed = true;
    });
    // Trying again cannot bring it back either.
    for _ in 0..2 {
        syncer.sync().await.unwrap();
        let change = rejected(&setup);
        assert_eq!(change.rejection.reason, "Someone else deleted the comment.");
        assert_eq!(change.rejection.in_jira.as_deref(), Some(&text("c0", None)));
        assert_eq!(change.edit, text("c0", Some("Green tea")));
        assert_eq!(in_jira(&setup), [body("Milk")]);
        setup.store().retry_change(change.id).unwrap();
    }

    // Two people can delete the same one.
    let (setup, mut syncer) = with_comments().await;
    change(&setup, "c0", "Tea", None);
    setup.change(|jira| jira.issues[0].delete_comment(0));
    syncer.sync().await.unwrap();
    assert_eq!(waiting(&setup), 0);
    assert_eq!(shown(&setup), [body("Milk")]);
}

#[tokio::test]
async fn a_lost_response_is_no_change_of_someone_else() {
    for new in [Some("Green tea"), None] {
        let (setup, _) = with_comments().await;
        change(&setup, "c0", "Tea", new);
        setup.change(|jira| jira.loses_responses = true);
        restart_and_sync(&setup).await;
        assert_eq!(waiting(&setup), 1);

        setup.change(|jira| jira.loses_responses = false);
        restart_and_sync(&setup).await;

        assert_eq!(waiting(&setup), 0);
        let expected: Vec<_> = new.into_iter().chain(["Milk"]).map(body).collect();
        assert_eq!(in_jira(&setup), expected);
        assert_eq!(shown(&setup), expected);
    }
}

#[tokio::test]
async fn keeps_the_text_when_jira_refuses_it() {
    let (setup, mut syncer) = with_comments().await;
    change(&setup, "c0", "Tea", Some("Green tea"));
    setup.change(|jira| jira.refusal = Some("Not allowed"));
    syncer.sync().await.unwrap();
    let change = rejected(&setup);
    assert!(change.rejection.reason.contains("Not allowed"));
    assert!(!change.rejection.is_conflict);
    assert_eq!(shown(&setup), [body("Tea"), body("Milk")]);

    setup.change(|jira| jira.refusal = None);
    setup.store().retry_change(change.id).unwrap();
    syncer.sync().await.unwrap();
    assert_eq!(waiting(&setup), 0);
    assert_eq!(in_jira(&setup), [body("Green tea"), body("Milk")]);
}

#[tokio::test]
async fn trying_a_text_again_does_not_bring_back_a_comment_that_is_about_to_be_deleted() {
    let (setup, mut syncer) = with_comments().await;
    change(&setup, "c0", "Tea", Some("Green tea"));
    setup.change(|jira| jira.refusal = Some("Not allowed"));
    syncer.sync().await.unwrap();
    setup.change(|jira| jira.refusal = None);
    let refused = rejected(&setup).id;
    change(&setup, "c0", "Tea", None);

    let again = setup.store().retry_change(refused);
    assert!(matches!(again, Err(StoreError::TextWaiting)));
    syncer.sync().await.unwrap();
    assert_eq!(in_jira(&setup), [body("Milk")]);
    assert_eq!(rejected(&setup).edit, text("c0", Some("Green tea")));
}

#[tokio::test]
async fn knows_what_jira_allows_once_the_issue_was_opened() {
    let (setup, mut syncer) = with_comments().await;
    let rights = |setup: &Setup| setup.details("1").own_comments.rights;
    let deletable = |setup: &Setup| setup.details("1").content.unwrap().deletable;
    assert_eq!(rights(&setup), CommentRights::default());

    setup.change(|jira| jira.keeps_comments = true);
    let loaded = syncer.login().unwrap().issue("1").await.unwrap();
    loaded.save(&mut setup.store()).unwrap();
    let expected = CommentRights {
        can_edit: true,
        can_delete: false,
    };
    assert_eq!(rights(&setup), expected);
    assert_eq!(deletable(&setup), Some(Deletable::None));

    // The answers for lists do not say so.
    setup.change(|jira| {
        jira.issues[0].summary = "Order more tea";
        jira.issues[0].changed = true;
        jira.issues[0].version += 1;
    });
    syncer.sync().await.unwrap();
    assert_eq!(setup.details("1").issue.summary, "Order more tea");
    assert_eq!(rights(&setup), expected);
    assert_eq!(deletable(&setup), Some(Deletable::None));
}
