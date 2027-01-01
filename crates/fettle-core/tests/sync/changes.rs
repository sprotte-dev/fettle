//! Changes made in Fettle on their way to a simulated Jira.

use std::collections::BTreeSet;

use fettle_core::{
    change::{Audience, Changes, DraftField, Edit, FieldEdit, LabelChange, NewComment},
    fields::{Field, FieldType, FieldValue},
    issue::{Issue, Parent, Priority},
    list::ListId,
    store::StoreError,
    sync::Syncer,
};

use jiff::civil::date;
use serde_json::json;

use crate::{
    fake_jira::{ME, SAM, Setup, me, mine, sam, status},
    restart_and_sync,
};

/// Two saved issues of the user.
async fn synced() -> (Setup, Syncer) {
    let setup = Setup::with_issues(vec![mine(1), mine(2)]).await;
    let mut syncer = setup.syncer();
    crate::sync(&mut syncer).await;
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

    change(&setup, Edit::Status(status("3").into()));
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
    setup.syncer().sync().await.unwrap();

    let jira = setup.jira();
    assert_eq!(jira.issues[0].status, "3");
    assert_eq!(jira.issues[0].assignee.as_deref(), Some(SAM));
    assert_eq!(jira.issues[0].comments.len(), 1);
    assert_eq!(changes(&setup), Changes::default());
}

#[tokio::test]
async fn a_sent_change_stays_visible_while_the_search_lags_behind() {
    let (setup, mut syncer) = synced().await;
    setup.change(crate::stale_search);

    change(&setup, Edit::Status(status("2").into()));
    change(&setup, comment("On it"));
    syncer.sync().await.unwrap();

    assert_eq!(first(&setup).status, status("2"));
    let details = setup.details("1");
    assert_eq!(details.comments.len(), 1);
    assert!(!details.comments[0].is_waiting);

    // After a restart, Fettle does not know any more which issues it has changed.
    setup.syncer().sync().await.unwrap();
    assert_eq!(first(&setup).status, status("2"));
    assert_eq!(setup.details("1").comments.len(), 1);
}

#[tokio::test]
async fn a_confirmed_change_is_not_sent_again_when_loading_the_issue_fails() {
    let (setup, _) = synced().await;
    let mut before = setup.jira().issues.clone();
    before[0].changed = true;
    setup.change(|jira| jira.outdated = Some(before));
    for edit in [Edit::Status(status("2").into()), comment("On it")] {
        change(&setup, edit);
        setup.change(|jira| jira.breaks_after_change = true);
        restart_and_sync(&setup).await;
        assert_eq!(changes(&setup), Changes::default());
        setup.change(|jira| {
            jira.breaks_after_change = false;
            jira.breaks_at = None;
        });
        // An answer from before the change does not undo it, not even after a restart.
        restart_and_sync(&setup).await;
        assert_eq!(first(&setup).status, status("2"));
    }
    assert_eq!(setup.details("1").comments.len(), 1);

    // Someone else goes back to the earlier status, which is no reason to change it again.
    setup.change(|jira| {
        jira.outdated = None;
        jira.issues[0].status = "1".into();
        jira.issues[0].changed = true;
    });
    restart_and_sync(&setup).await;
    assert_eq!(first(&setup).status, status("1"));
    assert_eq!(setup.jira().issues[0].comments.len(), 1);
    assert_eq!(changes(&setup), Changes::default());
}

#[tokio::test]
async fn the_window_learns_what_a_sent_change_affects_even_if_loading_fails() {
    let (setup, mut syncer) = synced().await;
    change(&setup, Edit::Status(status("2").into()));
    setup.change(|jira| jira.fails_to_search = true);

    assert!(syncer.sync().await.is_err());

    let changed = syncer.take_changed();
    assert_eq!(changed.issues, BTreeSet::from(["1".to_owned()]));
    assert_eq!(changed.lists, BTreeSet::from([ListId::Mine]));
}

#[tokio::test]
async fn a_lost_response_does_not_repeat_the_change() {
    let (setup, _) = synced().await;
    // The same text twice makes two comments.
    change(&setup, comment("Only once"));
    restart_and_sync(&setup).await;
    for edit in [
        comment("Only once"),
        Edit::Status(status("2").into()),
        Edit::Assignee(None),
    ] {
        change(&setup, edit);
        setup.change(|jira| jira.loses_responses = true);
        restart_and_sync(&setup).await;
        assert_eq!(changes(&setup).waiting, 1);
        setup.change(|jira| jira.loses_responses = false);
        restart_and_sync(&setup).await;
        assert_eq!(changes(&setup), Changes::default());
    }

    let jira = setup.jira();
    assert_eq!(jira.issues[0].comments.len(), 2);
    assert_eq!(jira.issues[0].status, "2");
    assert_eq!(jira.issues[0].assignee, None);
    assert_eq!(jira.issues[0].version, 4);
}

#[tokio::test]
async fn recovering_a_comment_already_loaded_keeps_jiras_issue_version() {
    let (setup, syncer) = synced().await;
    change(&setup, comment("Only once"));
    setup.change(|jira| jira.loses_responses = true);
    restart_and_sync(&setup).await;

    let loaded = syncer.login().unwrap().issue("1").await.unwrap();
    loaded.save(&mut setup.store()).unwrap();
    let updated = setup.details("1").issue.updated;
    setup.change(|jira| {
        jira.loses_responses = false;
        // A renamed status does not move the issue's update time.
        jira.issues[0].fields["status"] = json!({
            "id": "1", "name": "Open", "statusCategory": { "key": "new" }
        });
    });
    restart_and_sync(&setup).await;

    let details = setup.details("1");
    assert_eq!(details.issue.updated, updated);
    assert_eq!(details.details_from, Some(updated));
    assert_eq!(details.issue.status.name, "Open");
    assert_eq!(details.comment_count, 1);
    assert_eq!(details.comments.len(), 1);
    assert_eq!(changes(&setup), Changes::default());
}

#[tokio::test]
async fn formatting_replaces_the_cached_internal_comment_even_if_the_reload_fails() {
    let (setup, syncer) = synced().await;
    change(&setup, for_audience("Only once", Audience::Team));
    setup.change(|jira| jira.loses_responses = true);
    restart_and_sync(&setup).await;
    let loaded = syncer.login().unwrap().issue("1").await.unwrap();
    loaded.save(&mut setup.store()).unwrap();
    setup.change(|jira| {
        jira.loses_responses = false;
        jira.breaks_after_change = true;
    });
    restart_and_sync(&setup).await;

    let details = setup.details("1");
    assert_eq!(changes(&setup), Changes::default());
    assert_eq!(details.comment_count, 1);
    assert_eq!(details.comments.len(), 1);
    assert_eq!(details.comments[0].body, NewComment::from("Only once").body);
    assert!(details.comments[0].is_internal);
}

#[tokio::test]
async fn a_refused_change_is_undone_and_explained() {
    let (setup, mut syncer) = synced().await;
    setup.change(|jira| jira.refusal = Some("Close the subtasks first."));

    change(&setup, Edit::Status(status("3").into()));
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
async fn explains_that_jira_does_not_accept_a_picture() {
    let (setup, mut syncer) = synced().await;
    setup.change(|jira| jira.refusal = Some("ATTACHMENT_VALIDATION_ERROR"));
    let text = json!({ "type": "doc", "version": 1, "content": [] });

    change(&setup, Edit::Description(Some(text.clone())));
    syncer.sync().await.unwrap();

    let (reason, is_conflict) = rejection(&setup);
    assert!(
        reason.starts_with("Jira does not accept a picture"),
        "{reason}"
    );
    assert!(!is_conflict);
    assert_eq!(
        changes(&setup).rejected[0].edit,
        Edit::Description(Some(text))
    );
}

#[tokio::test]
async fn someone_elses_change_of_the_same_field_wins() {
    let (setup, mut syncer) = synced().await;
    change(&setup, Edit::Status(status("3").into()));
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
    change(&setup, Edit::Status(status("3").into()));
    setup.change(|jira| jira.issues[0].status = "3".into());

    syncer.sync().await.unwrap();

    assert_eq!(changes(&setup), Changes::default());
    assert_eq!(first(&setup).status, status("3"));
}

#[tokio::test]
async fn only_the_latest_of_several_unsent_changes_counts() {
    let (setup, _) = synced().await;
    change(&setup, Edit::Status(status("2").into()));
    change(&setup, Edit::Status(status("3").into()));
    assert_eq!(changes(&setup).waiting, 1);
    assert_eq!(first(&setup).status, status("3"));

    // Going back to what Jira has leaves nothing to send.
    let way_back = setup.details("1").transitions;
    assert!(
        way_back
            .iter()
            .flatten()
            .any(|transition| transition.id.is_empty() && transition.to == status("1"))
    );
    change(&setup, Edit::Status(status("1").into()));
    assert_eq!(changes(&setup), Changes::default());

    // After a lost response, the first change may be in Jira already.
    change(&setup, Edit::Status(status("2").into()));
    setup.change(|jira| jira.loses_responses = true);
    restart_and_sync(&setup).await;
    change(&setup, Edit::Status(status("1").into()));
    setup.change(|jira| jira.loses_responses = false);
    restart_and_sync(&setup).await;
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
    let names = || {
        let people = setup.store().assignable_people("1").unwrap();
        people
            .into_iter()
            .map(|person| person.name)
            .collect::<Vec<_>>()
    };
    syncer.load_people().await.unwrap();
    assert_eq!(names(), ["Demo Person", "Sam Potter"]);

    setup.change(|jira| {
        jira.user = Some(SAM);
        jira.issues[0].assignee = Some(SAM.into());
    });
    syncer.sync().await.unwrap();
    syncer.load_people().await.unwrap();
    assert_eq!(names(), ["Sam Potter", "Demo Person"]);
}

#[tokio::test]
async fn finds_a_lost_comment_after_a_hundred_older_comments() {
    let (setup, _) = synced().await;
    setup.change(|jira| {
        jira.issues[0].comments = vec![json!({ "body": "Older" }); 100];
        jira.loses_responses = true;
    });
    change(&setup, comment("Only once"));
    restart_and_sync(&setup).await;

    setup.change(|jira| jira.loses_responses = false);
    restart_and_sync(&setup).await;

    assert_eq!(setup.jira().issues[0].comments.len(), 101);
    assert_eq!(changes(&setup), Changes::default());
}

#[tokio::test]
async fn trying_a_comment_again_does_not_repeat_it() {
    let (setup, _) = synced().await;
    change(&setup, comment("Only once"));
    setup.change(|jira| jira.loses_responses = true);
    restart_and_sync(&setup).await;

    // Without access, Fettle cannot find out that the comment has arrived.
    let hidden = setup.jira().issues.remove(0);
    restart_and_sync(&setup).await;
    let id = changes(&setup).rejected[0].id;
    setup.change(|jira| {
        jira.loses_responses = false;
        jira.issues.insert(0, hidden);
    });
    setup.store().retry_change(id).unwrap();
    restart_and_sync(&setup).await;

    assert_eq!(setup.jira().issues[0].comments.len(), 1);
    assert_eq!(changes(&setup), Changes::default());
}

#[tokio::test]
async fn a_change_that_always_fails_does_not_block_the_others_forever() {
    let (setup, _) = synced().await;
    setup.change(|jira| jira.breaks_at = Some(1));
    change(&setup, Edit::Status(status("3").into()));
    setup
        .store()
        .change("2", Edit::Status(status("3").into()))
        .unwrap();

    for _ in 1..5 {
        restart_and_sync(&setup).await;
    }
    restart_and_sync(&setup).await;

    assert_eq!(setup.requests_to("/rest/api/3/issue/1").await, 5);
    assert_eq!(setup.jira().issues[1].status, "3");
    assert!(rejection(&setup).0.contains("HTTP 500"));
}

#[tokio::test]
async fn a_failed_write_has_the_same_five_request_budget_as_a_failed_preflight() {
    let (setup, _) = synced().await;
    setup.change(|jira| jira.failing = Some(("issue/1/transitions", 500)));
    change(&setup, Edit::Status(status("3").into()));

    for _ in 1..5 {
        restart_and_sync(&setup).await;
    }
    restart_and_sync(&setup).await;

    assert_eq!(
        setup.requests_to("/rest/api/3/issue/1/transitions").await,
        5
    );
    assert!(rejection(&setup).0.contains("HTTP 500"));
}

#[tokio::test]
async fn a_newer_choice_survives_the_rejection_of_an_older_one() {
    let (setup, _) = synced().await;
    setup.change(|jira| jira.breaks_at = Some(1));
    change(&setup, Edit::Status(status("2").into()));
    restart_and_sync(&setup).await;
    change(&setup, Edit::Status(status("3").into()));

    setup.change(|jira| {
        jira.breaks_at = None;
        jira.forbidden_status = Some("2");
    });
    restart_and_sync(&setup).await;

    assert_eq!(setup.jira().issues[0].status, "3");
    assert_eq!(changes(&setup), Changes::default());
}

#[tokio::test]
async fn every_field_reaches_jira_and_shows_at_once() {
    let (setup, mut syncer) = synced().await;
    let text = json!({ "type": "doc", "version": 1, "content": [] });
    let priority = Priority {
        id: "2".into(),
        name: "High".into(),
    };
    let parent = Parent {
        id: "2".into(),
        key: "DEMO-2".into(),
        summary: "Kettle does not whistle".into(),
    };
    for edit in [
        Edit::Summary("Kettle is silent".into()),
        Edit::Description(Some(text.clone())),
        Edit::Priority(Some(priority.clone())),
        Edit::Due(Some(date(2027, 1, 31))),
        Edit::Parent(Some(parent.clone())),
    ] {
        change(&setup, edit);
    }

    let details = setup.details("1");
    assert_eq!(details.issue.summary, "Kettle is silent");
    assert_eq!(details.description, Some(text.clone()));
    assert_eq!(details.issue.priority, Some(priority));
    assert_eq!(details.issue.fields.due, Some(date(2027, 1, 31)));
    assert_eq!(details.issue.fields.parent, Some(parent));

    syncer.sync().await.unwrap();

    assert_eq!(changes(&setup), Changes::default());
    let mut sent = setup.details("1");
    assert!(sent.issue.updated > details.issue.updated);
    assert_eq!(sent.details_from, Some(sent.issue.updated));
    sent.issue.updated = details.issue.updated;
    sent.details_from = details.details_from;
    // Sending has loaded the issue on its own, which also tells what can be changed.
    sent.content.as_mut().unwrap().form = None;
    sent.issue.fields.is_locked = false;
    assert_eq!(sent, details);
    assert_eq!(setup.jira().issues[0].fields["duedate"], "2027-01-31");
    assert_eq!(setup.jira().issues[0].fields["description"], text);

    change(&setup, Edit::Priority(None));
    change(&setup, Edit::Parent(None));
    syncer.sync().await.unwrap();

    assert_eq!(changes(&setup), Changes::default());
    let cleared = setup.details("1").issue;
    assert_eq!(cleared.priority, None);
    assert_eq!(cleared.fields.parent, None);
}

#[tokio::test]
async fn labels_add_up_and_keep_those_of_others() {
    let (setup, mut syncer) = synced().await;
    setup.change(|jira| {
        jira.issues[0].fields = json!({ "labels": ["old", "kitchen"] });
        jira.issues[0].changed = true;
    });
    syncer.sync().await.unwrap();
    let labels = |added: &[&str], removed: &[&str]| {
        let list = |labels: &[&str]| labels.iter().map(|label| (*label).to_owned()).collect();
        Edit::Labels(LabelChange {
            added: list(added),
            removed: list(removed),
        })
    };

    change(&setup, labels(&["tea"], &[]));
    change(&setup, labels(&["urgent"], &["old"]));
    assert_eq!(first(&setup).fields.labels, ["kitchen", "tea", "urgent"]);

    setup.change(|jira| {
        jira.issues[0].fields = json!({ "labels": ["old", "kitchen", "from-sam"] });
    });
    syncer.sync().await.unwrap();

    let expected = ["kitchen", "from-sam", "tea", "urgent"];
    assert_eq!(setup.jira().issues[0].fields["labels"], json!(expected));
    assert_eq!(first(&setup).fields.labels, expected);
    assert_eq!(changes(&setup), Changes::default());
}

#[tokio::test]
async fn notices_a_change_that_arrived_while_the_user_was_typing() {
    let (setup, mut syncer) = synced().await;
    let before = Edit::Summary(first(&setup).summary);
    setup.change(|jira| {
        jira.issues[0].summary = "Kettle leaks";
        jira.issues[0].changed = true;
    });
    syncer.sync().await.unwrap();

    let edit = Edit::Summary("Kettle is silent".into());
    let own = Some(before.clone());
    setup.store().change_from("1", edit, own).unwrap();
    syncer.sync().await.unwrap();

    let reason = "Someone else changed the summary to \"Kettle leaks\".";
    assert_eq!(rejection(&setup), (reason.to_owned(), true));
    assert_eq!(first(&setup).summary, "Kettle leaks");
    // The text can become a draft again and still knows what it was based on.
    assert_eq!(changes(&setup).rejected[0].before, Some(before));
}

#[tokio::test]
async fn labels_that_have_arrived_are_not_sent_again() {
    let (setup, _) = synced().await;
    let edit = Edit::Labels(LabelChange {
        added: vec!["tea".into()],
        removed: Vec::new(),
    });
    change(&setup, edit);
    setup.change(|jira| jira.loses_responses = true);
    restart_and_sync(&setup).await;
    setup.change(|jira| {
        jira.loses_responses = false;
        jira.refusal = Some("This would be the second time");
    });

    restart_and_sync(&setup).await;

    assert_eq!(changes(&setup), Changes::default());
}

#[tokio::test]
async fn a_rejected_text_stays_until_the_user_decides() {
    let (setup, mut syncer) = synced().await;
    setup.change(|jira| jira.refusal = Some("Too long"));
    change(&setup, Edit::Summary("First try".into()));
    syncer.sync().await.unwrap();

    setup.change(|jira| jira.refusal = None);
    change(&setup, Edit::Summary("Second try".into()));
    syncer.sync().await.unwrap();

    assert_eq!(first(&setup).summary, "Second try");
    assert_eq!(rejection(&setup).0, "Too long");
    let id = changes(&setup).rejected[0].id;
    setup.store().retry_change(id).unwrap();
    syncer.sync().await.unwrap();
    assert_eq!(first(&setup).summary, "First try");
    assert_eq!(changes(&setup), Changes::default());
}

#[tokio::test]
async fn trying_an_older_text_again_never_replaces_a_newer_one_that_still_waits() {
    let document = |text: &str| NewComment::from(text).body;
    let summary = |text: &str| (Edit::Summary(text.into()), json!(text));
    let description = |text| (Edit::Description(Some(document(text))), document(text));
    let steps = |text| {
        let edit = Edit::Field(FieldEdit {
            field: Field {
                id: "customfield_9".into(),
                name: "Steps".into(),
                kind: FieldType::LongText,
            },
            value: Some(FieldValue::LongText(document(text))),
        });
        (edit, document(text))
    };
    for (id, (older, old_value), (newer, new_value)) in [
        ("summary", summary("First"), summary("Second")),
        ("description", description("First"), description("Second")),
        ("customfield_9", steps("First"), steps("Second")),
    ] {
        for was_attempted in [false, true] {
            let (setup, mut syncer) = synced().await;
            let in_jira = || setup.jira().issues[0].fields[id].clone();
            setup.change(|jira| jira.refusal = Some("Too long"));
            change(&setup, older.clone());
            syncer.sync().await.unwrap();
            setup.change(|jira| jira.refusal = None);
            change(&setup, newer.clone());
            if was_attempted {
                let attempt = "UPDATE changes SET may_have_arrived = 1 WHERE rejection IS NULL";
                setup.connection().execute(attempt, []).unwrap();
            }

            let before = changes(&setup);
            let refused = before.rejected[0].id;
            let again = setup.store().retry_change(refused);
            assert!(matches!(again, Err(StoreError::TextWaiting)), "{id}");
            assert_eq!(changes(&setup), before);
            syncer.sync().await.unwrap();
            assert_eq!(in_jira(), new_value);

            // The user can still decide to replace what Jira has by now.
            setup.store().retry_change(refused).unwrap();
            syncer.sync().await.unwrap();
            assert_eq!(in_jira(), old_value);
            assert_eq!(changes(&setup), Changes::default());
        }
    }
}

#[tokio::test]
async fn an_issue_with_a_draft_or_rejection_returns_with_its_account() {
    let (setup, mut syncer) = synced().await;
    let draft = crate::setup::draft();
    let field = DraftField::Comment;
    setup
        .store()
        .save_draft("2", field.clone(), Some(&draft))
        .unwrap();
    setup.change(|jira| {
        jira.refusal = Some("Too long");
        jira.issues[1].assignee = None;
    });
    change(&setup, Edit::Summary("First try".into()));
    syncer.sync().await.unwrap();
    let id = changes(&setup).rejected[0].id;

    setup.change(|jira| {
        jira.refusal = None;
        jira.user = Some(SAM);
        jira.issues[0].assignee = None;
    });
    setup.syncer().sync().await.unwrap();
    assert!(setup.saved().is_empty());
    // The notice may still be open in the window.
    setup.store().retry_change(id).unwrap();

    setup.change(|jira| jira.user = None);
    setup.syncer().sync().await.unwrap();
    assert_eq!(setup.saved_ids(), ["1", "2"]);
    assert_eq!(setup.store().draft("2", field).unwrap(), Some(draft));
    assert_eq!(rejection(&setup).0, "Too long");
}

#[tokio::test]
async fn another_accounts_cached_ids_do_not_hide_drafts_or_rejections() {
    let (setup, mut syncer) = synced().await;
    let draft = crate::setup::draft();
    setup
        .store()
        .save_draft("2", DraftField::Comment, Some(&draft))
        .unwrap();
    setup.change(|jira| jira.refusal = Some("Too long"));
    change(&setup, Edit::Summary("First try".into()));
    syncer.sync().await.unwrap();

    setup.change(|jira| {
        jira.user = Some(SAM);
        for issue in &mut jira.issues {
            issue.assignee = Some(SAM.into());
        }
    });
    setup.syncer().sync().await.unwrap();
    assert_eq!(setup.saved_ids(), ["1", "2"]);

    setup.change(|jira| {
        jira.user = None;
        for issue in &mut jira.issues {
            issue.assignee = None;
            issue.summary = "Recovered";
        }
    });
    setup.syncer().sync().await.unwrap();
    assert_eq!(setup.saved_ids(), ["1", "2"]);
    assert!(
        setup
            .saved()
            .iter()
            .all(|issue| issue.summary == "Recovered")
    );
    assert_eq!(rejection(&setup).0, "Too long");
    assert_eq!(
        setup.store().draft("2", DraftField::Comment).unwrap(),
        Some(draft)
    );
}

#[tokio::test]
async fn late_people_and_pictures_cannot_follow_an_account_switch() {
    let (setup, mut syncer) = synced().await;
    let login = syncer.login().unwrap();
    let mut person = me();
    person.id = "old".into();
    person.picture = Some("https://pictures.example/old".into());

    setup.change(|jira| {
        jira.user = Some(SAM);
        jira.issues[0].assignee = Some(SAM.into());
    });
    setup.syncer().sync().await.unwrap();

    let mut store = setup.store();
    assert!(
        store
            .save_people_for(login.account(), "DEMO", vec![person])
            .is_err()
    );
    syncer.load_people().await.unwrap();
    assert_eq!(store.people_in_project("DEMO").unwrap(), None);
    assert_eq!(store.picture("old").unwrap(), None);
}

#[tokio::test]
async fn an_issue_taken_over_stays_in_the_list_when_the_next_load_fails() {
    let (setup, _) = synced().await;
    let mut store = setup.store();
    store.keep_issue("1").unwrap();
    store.change("1", Edit::Assignee(None)).unwrap();
    setup.syncer().sync().await.unwrap();
    store.change("1", Edit::Assignee(Some(me()))).unwrap();
    setup.change(|jira| jira.fails_to_search = true);

    assert!(setup.syncer().sync().await.is_err());

    assert_eq!(changes(&setup), Changes::default());
    assert_eq!(store.list(&ListId::Mine).unwrap().issues.len(), 2);
}

fn for_audience(text: &str, audience: Audience) -> Edit {
    Edit::Comment(NewComment {
        audience: Some(audience),
        ..NewComment::from(text)
    })
}

#[tokio::test]
async fn an_internal_comment_is_never_public_and_keeps_its_formatting() {
    let (setup, mut syncer) = synced().await;
    let mention = json!({ "type": "mention", "attrs": { "id": SAM, "text": "@Sam" } });
    let body = json!({ "type": "doc", "version": 1, "content": [
        { "type": "paragraph", "content": [mention] },
    ] });
    change(
        &setup,
        Edit::Comment(NewComment {
            audience: Some(Audience::Team),
            body: body.clone(),
            parent_id: None,
        }),
    );
    assert!(setup.details("1").comments[0].is_internal);

    syncer.sync().await.unwrap();

    let details = setup.details("1");
    assert_eq!(details.comments.len(), 1);
    assert_eq!(details.comments[0].body, body);
    assert!(details.comments[0].is_internal);
    assert_eq!(changes(&setup), Changes::default());
}

#[tokio::test]
async fn customers_see_a_comment_only_when_the_user_says_so() {
    let (setup, mut syncer) = synced().await;
    setup.change(|jira| jira.has_customers = true);

    change(&setup, for_audience("We are on it", Audience::Customers));
    // Nobody was asked, for example because the text is from an older version of Fettle.
    change(&setup, comment("They are annoying"));
    syncer.sync().await.unwrap();

    let is_internal: Vec<_> = setup
        .details("1")
        .comments
        .iter()
        .map(|comment| comment.is_internal)
        .collect();
    assert_eq!(is_internal, [false, true]);
}

#[tokio::test]
async fn asks_for_the_project_when_the_issue_does_not_name_its_type() {
    // Unknown project types might have customers.
    for (kind, internal) in [("customer_service", true), ("software", false)] {
        let (setup, mut syncer) = synced().await;
        setup.change(|jira| {
            jira.issues[0].fields = json!({
                "project": { "id": "10", "key": "DEMO", "name": "Demo" }
            });
            jira.project_type = Some(kind);
        });
        change(&setup, comment("On it"));
        syncer.sync().await.unwrap();
        assert_eq!(
            setup.details("1").comments[0].is_internal,
            internal,
            "{kind}"
        );
    }
}

#[tokio::test]
async fn a_lost_response_keeps_sams_comment_and_author() {
    for audience in [Audience::Team, Audience::Customers] {
        let setup = Setup::with_issues(vec![mine(1)]).await;
        setup.change(|jira| {
            jira.user = Some(SAM);
            jira.issues[0].assignee = Some(SAM.into());
        });
        let mut syncer = setup.syncer();
        crate::sync(&mut syncer).await;
        change(&setup, for_audience("Only once", audience));
        setup.change(|jira| jira.loses_responses = true);
        restart_and_sync(&setup).await;

        setup.change(|jira| jira.loses_responses = false);
        restart_and_sync(&setup).await;

        assert_eq!(changes(&setup), Changes::default());
        assert_eq!(setup.jira().issues[0].comments.len(), 1);
        let comments = setup.details("1").comments;
        assert_eq!(comments[0].author, Some(sam()));
        assert_eq!(comments[0].body, NewComment::from("Only once").body);
        assert_eq!(comments[0].is_internal, audience == Audience::Team);
    }
}

#[tokio::test]
async fn a_lost_response_does_not_repeat_an_internal_comment() {
    let (setup, _) = synced().await;
    change(&setup, for_audience("Only once", Audience::Team));
    setup.change(|jira| jira.loses_responses = true);

    // First the answer to the text is lost, then the one to its formatting.
    for _ in 0..2 {
        restart_and_sync(&setup).await;
        assert_eq!(changes(&setup).waiting, 1);
    }
    setup.change(|jira| jira.loses_responses = false);
    restart_and_sync(&setup).await;

    let details = setup.details("1");
    assert_eq!(details.comments.len(), 1);
    let sent = NewComment::from("Only once");
    assert_eq!(details.comments[0].body, sent.body);
    assert_eq!(changes(&setup), Changes::default());
}

#[tokio::test]
async fn recovers_an_internal_card_sent_before_or_after_an_upgrade() {
    for legacy in [true, false] {
        let (setup, _) = synced().await;
        let url = "https://tea.example";
        let mut sent = NewComment::from("See ");
        sent.audience = Some(Audience::Team);
        let card = json!({"type": "inlineCard", "attrs": {"url": url}});
        sent.body["content"][0]["content"]
            .as_array_mut()
            .unwrap()
            .push(card);
        change(&setup, Edit::Comment(sent.clone()));
        setup.change(|jira| jira.loses_responses = true);
        restart_and_sync(&setup).await;
        setup.change(|jira| {
            jira.loses_responses = false;
            let text = &mut jira.issues[0].comments[0]["body"]["content"][0];
            assert!(text.as_str().unwrap().contains(url));
            if legacy {
                *text = json!(text.as_str().unwrap().replace(url, ""));
            }
        });

        restart_and_sync(&setup).await;

        assert_eq!(changes(&setup), Changes::default());
        let jira = setup.jira();
        assert_eq!(jira.issues[0].comments.len(), 1);
        assert_eq!(jira.issues[0].comments[0]["body"], sent.body);
        assert_eq!(jira.issues[0].version, 2);
    }
}

#[tokio::test]
async fn says_what_has_arrived_of_an_internal_comment() {
    let (setup, mut syncer) = synced().await;
    setup.change(|jira| jira.refusal = Some("This is not a request"));
    change(&setup, for_audience("Only for us", Audience::Team));
    syncer.sync().await.unwrap();
    assert!(rejection(&setup).0.contains("was not sent"));
    assert!(rejection(&setup).0.contains("This is not a request"));

    setup.change(|jira| {
        jira.refusal = None;
        jira.formatting_error = Some(403);
    });
    let id = changes(&setup).rejected[0].id;
    setup.store().retry_change(id).unwrap();
    syncer.sync().await.unwrap();
    assert!(rejection(&setup).0.contains("can already read"));
    assert!(changes(&setup).rejected[0].rejection.has_arrived);

    setup.change(|jira| jira.formatting_error = None);
    setup.store().retry_change(id).unwrap();
    syncer.sync().await.unwrap();
    assert_eq!(setup.jira().issues[0].comments.len(), 1);
    assert_eq!(changes(&setup), Changes::default());
}

#[tokio::test]
async fn an_internal_comment_also_works_without_a_request() {
    let (setup, mut syncer) = synced().await;
    setup.change(|jira| jira.has_no_requests = true);
    change(&setup, for_audience("Only for us", Audience::Team));

    syncer.sync().await.unwrap();

    assert_eq!(changes(&setup), Changes::default());
    let details = setup.details("1");
    assert_eq!(details.comments.len(), 1);
    assert!(details.comments[0].is_internal);
}

#[tokio::test]
async fn says_what_has_arrived_when_jira_keeps_failing() {
    for failing in [408, 500] {
        let (setup, _) = synced().await;
        change(&setup, for_audience("Only for us", Audience::Team));
        setup.change(|jira| jira.formatting_error = Some(failing));

        for _ in 0..5 {
            restart_and_sync(&setup).await;
        }

        assert_eq!(setup.requests_to("/rest/api/3/issue/1/comment/c0").await, 5);
        let rejection = &changes(&setup).rejected[0].rejection;
        assert!(rejection.has_arrived);
        assert!(rejection.reason.contains("can already read"));
        assert_eq!(setup.jira().issues[0].comments.len(), 1);
    }
}

#[tokio::test]
async fn a_quick_second_edit_is_no_conflict_when_jira_only_numbers_the_paragraphs() {
    let (setup, mut syncer) = synced().await;
    let text = |words: &str, attrs: serde_json::Value| {
        json!({ "type": "doc", "version": 1, "content": [
            { "type": "paragraph", "attrs": attrs, "content": [{ "type": "text", "text": words }] },
        ] })
    };
    let first = Edit::Description(Some(text("First", json!({}))));
    change(&setup, first.clone());
    syncer.sync().await.unwrap();
    setup.change(|jira| {
        let numbered = text("First", json!({ "localId": "1a" }));
        jira.issues[0].fields["description"] = numbered;
    });

    let second = Edit::Description(Some(text("Second", json!({}))));
    setup
        .store()
        .change_from("1", second, Some(first.clone()))
        .unwrap();
    syncer.sync().await.unwrap();
    assert_eq!(changes(&setup), Changes::default());

    let third = Edit::Description(Some(text("Third", json!({}))));
    setup.store().change_from("1", third, Some(first)).unwrap();
    syncer.sync().await.unwrap();
    assert!(rejection(&setup).1);
}

#[tokio::test]
async fn sends_a_comment_that_an_older_version_has_saved() {
    let (setup, mut syncer) = synced().await;
    let account = setup.store().sync_state().unwrap().unwrap().account;
    setup
        .connection()
        .execute(
            r#"INSERT INTO changes (account, issue_id, issue_key, edit, before, created_ms)
               VALUES (?1, '1', 'DEMO-1', '{"field":"comment","value":"Green tea\nplease"}', NULL,
                       1798365500000)"#,
            [account],
        )
        .unwrap();
    let expected = NewComment::from("Green tea\nplease");
    assert_eq!(setup.details("1").comments[0].body, expected.body);

    syncer.sync().await.unwrap();

    assert_eq!(setup.jira().issues[0].comments[0]["body"], expected.body);
    let mark = &setup.jira().issues[0].comments[0]["properties"][0]["value"]["id"];
    assert!(mark.as_str().unwrap().starts_with("1798365500000-"));
    assert_eq!(changes(&setup), Changes::default());
}

#[tokio::test]
async fn recovers_a_comment_after_a_hundred_newer_replies() {
    for audience in [Audience::Team, Audience::Customers] {
        let (setup, _) = synced().await;
        change(&setup, for_audience("Only once", audience));
        setup.change(|jira| jira.loses_responses = true);
        restart_and_sync(&setup).await;
        setup.change(|jira| {
            jira.loses_responses = false;
            let replies = (0..100).map(|_| json!({"by": SAM, "body": NewComment::from("Hi").body}));
            jira.issues[0].comments.extend(replies);
        });

        restart_and_sync(&setup).await;

        assert_eq!(changes(&setup), Changes::default());
        let jira = setup.jira();
        let issue = &jira.issues[0];
        assert_eq!(issue.comments.len(), 101);
        assert_eq!(
            issue.comments[0]["body"],
            NewComment::from("Only once").body
        );
        assert_eq!(
            issue.version,
            if audience == Audience::Team { 2 } else { 1 }
        );
    }
}

#[tokio::test]
async fn never_overwrites_or_reposts_ambiguous_internal_comments() {
    let (setup, _) = synced().await;
    change(&setup, for_audience("Only once", Audience::Team));
    setup.change(|jira| jira.loses_responses = true);
    restart_and_sync(&setup).await;
    setup.change(|jira| {
        jira.loses_responses = false;
        let comments = &mut jira.issues[0].comments;
        comments.push(comments[0].clone());
    });

    restart_and_sync(&setup).await;

    assert!(changes(&setup).rejected[0].rejection.has_arrived);
    assert_eq!(setup.jira().issues[0].version, 1);
}

fn reply(text: &str, audience: Option<Audience>) -> Edit {
    Edit::Comment(NewComment {
        audience,
        parent_id: Some("c0".into()),
        ..NewComment::from(text)
    })
}

/// DEMO-1 with an internal comment to reply to. Customers can see the issue.
async fn with_internal_comment() -> (Setup, Syncer) {
    let (setup, mut syncer) = synced().await;
    setup.change(|jira| jira.has_customers = true);
    change(&setup, for_audience("Root", Audience::Team));
    syncer.sync().await.unwrap();
    (setup, syncer)
}

#[tokio::test]
async fn a_reply_goes_into_the_thread_and_only_to_those_whom_the_user_has_chosen() {
    let (setup, mut syncer) = with_internal_comment().await;
    let all = [None, Some(Audience::Team), Some(Audience::Customers)];
    for audience in all {
        change(&setup, reply("Same here", audience));
    }
    let shown = |setup: &Setup| -> Vec<_> {
        let comments = setup.details("1").comments.into_iter().skip(1);
        comments
            .map(|comment| (comment.parent_id, comment.is_internal))
            .collect()
    };
    let expected = [true, true, false].map(|is_internal| (Some("c0".to_owned()), is_internal));

    syncer.sync().await.unwrap();

    assert_eq!(changes(&setup), Changes::default());
    assert_eq!(shown(&setup), expected);
    // The way for internal comments has no replies, so they are complete from the start.
    let path = "/rest/servicedeskapi/request/1/comment";
    assert_eq!(setup.requests_to(path).await, 1);
    assert_eq!(setup.requests_to("/rest/api/3/issue/1/comment/c1").await, 0);
}

#[tokio::test]
async fn a_lost_response_does_not_repeat_a_reply() {
    for audience in [Audience::Team, Audience::Customers] {
        let (setup, _) = with_internal_comment().await;
        change(&setup, reply("Only once", Some(audience)));
        setup.change(|jira| jira.loses_responses = true);
        restart_and_sync(&setup).await;
        assert_eq!(changes(&setup).waiting, 1);

        setup.change(|jira| jira.loses_responses = false);
        restart_and_sync(&setup).await;

        assert_eq!(changes(&setup), Changes::default());
        assert_eq!(setup.jira().issues[0].comments.len(), 2);
        let is_internal = setup.details("1").comments[1].is_internal;
        assert_eq!(is_internal, audience == Audience::Team);
    }
}

#[tokio::test]
async fn removes_a_reply_that_jira_shows_to_customers_against_the_will_of_the_user() {
    for loses_response in [false, true] {
        let (setup, _) = with_internal_comment().await;
        change(&setup, reply("Only for us", Some(Audience::Team)));
        setup.change(|jira| {
            jira.publishes_replies = true;
            jira.loses_responses = loses_response;
        });
        restart_and_sync(&setup).await;
        setup.change(|jira| jira.loses_responses = false);
        restart_and_sync(&setup).await;

        assert_eq!(setup.jira().issues[0].comments.len(), 1);
        assert!(
            rejection(&setup)
                .0
                .contains("did not keep this reply internal")
        );
        assert_eq!(setup.details("1").comments.len(), 1);
        // As if Fettle had quit before it could save the rejection.
        let id = changes(&setup).rejected[0].id;
        setup.store().retry_change(id).unwrap();
        setup.change(|jira| jira.publishes_replies = false);
        restart_and_sync(&setup).await;
        assert!(changes(&setup).rejected[0].rejection.has_arrived);
        assert_eq!(setup.jira().issues[0].comments.len(), 1);
    }
}

#[tokio::test]
async fn does_not_repeat_a_public_reply_that_someone_has_deleted() {
    let (setup, mut syncer) = with_internal_comment().await;
    change(&setup, reply("Only for us", Some(Audience::Team)));
    setup.change(|jira| {
        jira.publishes_replies = true;
        jira.failing = Some(("issue/1", 503));
    });
    syncer.sync().await.unwrap();
    assert_eq!(setup.jira().issues[0].comments.len(), 2);
    setup.change(|jira| {
        jira.failing = None;
        jira.issues[0].comments.truncate(1);
    });

    restart_and_sync(&setup).await;

    assert!(changes(&setup).rejected[0].rejection.has_arrived);
    assert_eq!(setup.jira().issues[0].comments.len(), 1);
}

#[tokio::test]
async fn keeps_a_reply_that_jira_refuses() {
    let (setup, mut syncer) = with_internal_comment().await;
    setup.change(|jira| {
        jira.issues[0].comments.clear();
    });
    change(&setup, reply("Same here", Some(Audience::Team)));

    syncer.sync().await.unwrap();

    assert!(rejection(&setup).0.contains("Parent not found"));
    let rejected = &changes(&setup).rejected[0];
    assert!(!rejected.rejection.has_arrived);
    assert_eq!(rejected.edit, reply("Same here", Some(Audience::Team)));
}
