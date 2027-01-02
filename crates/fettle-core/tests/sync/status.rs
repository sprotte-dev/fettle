//! Status changes together with the fields that Jira requires for them.

use fettle_core::{
    change::{Edit, FieldEdit, IssueEdit, NewStatus, RejectedChange},
    fields::{Field, FieldType, FieldValue, FilledField},
    issue::{Person, Resolution},
    store::StoreError,
    sync::Syncer,
};
use jiff::SignedDuration;
use serde_json::{Value, json};

use crate::{
    fake_jira::{FakeIssue, FakeJira, ME, SAM, Setup, me, mine, sam, status},
    lists::load_all,
    restart_and_sync, sync,
};

/// Jira requires a reviewer and notes for "Done".
async fn setup() -> (Setup, Syncer) {
    let required = |name: &str, kind: &str| {
        let custom = format!("com.atlassian.jira.plugin.system.customfieldtypes:{kind}");
        json!({
            "name": name,
            "required": true,
            "operations": ["set"],
            "schema": { "type": "any", "custom": custom },
        })
    };
    setup_with(json!({
        "customfield_7": required("Reviewer", "userpicker"),
        "customfield_8": required("Notes", "textfield"),
    }))
    .await
}

async fn setup_with(asks_for_fields: Value) -> (Setup, Syncer) {
    let setup = Setup::new(FakeJira {
        issues: vec![FakeIssue {
            fields: json!({ "issuetype": { "id": "1", "name": "Task", "subtask": false } }),
            ..mine(1)
        }],
        custom_fields: vec![
            ("customfield_7", "Reviewer", "userpicker"),
            ("customfield_8", "Notes", "textfield"),
        ],
        asks_for_fields,
        ..Default::default()
    })
    .await;
    let mut syncer = setup.syncer();
    sync(&mut syncer).await;
    load_all(&mut syncer, None).await;
    (setup, syncer)
}

fn filled(id: &str, name: &str, kind: FieldType, value: FieldValue) -> FilledField {
    let field = Field {
        id: id.into(),
        name: name.into(),
        kind,
    };
    FilledField { field, value }
}

fn reviewer(person: Person) -> FilledField {
    let value = FieldValue::People(vec![person]);
    filled("customfield_7", "Reviewer", FieldType::Person, value)
}

fn notes(text: &str) -> FilledField {
    let value = FieldValue::Text(text.into());
    filled("customfield_8", "Notes", FieldType::Text, value)
}

fn to(id: &str, fields: Vec<FilledField>) -> Edit {
    Edit::Status(NewStatus {
        fields,
        ..status(id).into()
    })
}

fn change(setup: &Setup, edit: Edit) {
    setup.store().change("1", edit).unwrap();
}

/// What someone else does in Jira.
fn meanwhile(setup: &Setup, change: impl FnOnce(&mut FakeIssue)) {
    setup.change(|jira| {
        change(&mut jira.issues[0]);
        jira.issues[0].changed = true;
    });
}

fn in_jira(setup: &Setup) -> (String, Value, Value) {
    let FakeIssue { status, fields, .. } = setup.jira().issues[0].clone();
    let reviewer = fields["customfield_7"]["accountId"].clone();
    (status, reviewer, fields["customfield_8"].clone())
}

fn is_settled(setup: &Setup) -> bool {
    let changes = setup.store().changes().unwrap();
    changes.waiting == 0 && changes.rejected.is_empty()
}

#[tokio::test]
async fn several_issues_are_only_asked_for_what_each_of_them_lacks() {
    let (setup, mut syncer) = setup().await;
    let asked = |setup: &Setup| {
        let changes = setup.store().transitions_of(&["1".to_owned()]).unwrap();
        let ways = changes[0].transitions.clone().unwrap();
        let done = ways.into_iter().find(|way| way.to.id == "3").unwrap();
        let fields = done.fields.into_iter().map(|asked| asked.field.name);
        fields.collect::<Vec<_>>()
    };
    assert_eq!(asked(&setup), ["Notes", "Reviewer"]);

    meanwhile(&setup, |issue| {
        issue.fields["customfield_8"] = json!("Works")
    });
    sync(&mut syncer).await;
    assert_eq!(asked(&setup), ["Reviewer"]);

    // A value that is not sent yet counts as well.
    let value = FieldValue::People(vec![sam()]);
    change(
        &setup,
        Edit::Field(FieldEdit {
            field: reviewer(sam()).field,
            value: Some(value),
        }),
    );
    assert!(asked(&setup).is_empty());
}

#[tokio::test]
async fn another_status_keeps_what_was_filled_in_for_the_first_one() {
    let (setup, mut syncer) = setup().await;
    change(&setup, to("3", vec![reviewer(sam()), notes("Works")]));
    change(&setup, to("2", vec![]));
    // The issue shows it, so nothing is missing for the next status.
    let transitions = setup.details("1").transitions.unwrap();
    assert!(transitions.iter().all(|way| way.fields.is_empty()));

    sync(&mut syncer).await;
    assert!(is_settled(&setup));
    assert_eq!(in_jira(&setup), ("2".into(), json!(SAM), json!("Works")));
}

#[tokio::test]
async fn going_back_to_the_first_status_keeps_what_was_filled_in() {
    let (setup, mut syncer) = setup().await;
    let first = setup.jira().issues[0].status.clone();
    change(&setup, to("3", vec![reviewer(sam()), notes("Works")]));
    change(&setup, to(&first, vec![]));

    sync(&mut syncer).await;
    assert!(is_settled(&setup));
    assert_eq!(in_jira(&setup), (first, json!(SAM), json!("Works")));
}

#[tokio::test]
async fn a_status_never_replaces_the_value_of_someone_else() {
    let (setup, mut syncer) = setup().await;
    change(&setup, to("3", vec![reviewer(me()), notes("Works")]));
    meanwhile(&setup, |issue| {
        issue.fields["customfield_7"] = json!({ "accountId": SAM, "displayName": "Sam Potter" });
    });
    sync(&mut syncer).await;

    let rejected = setup.store().changes().unwrap().rejected.remove(0);
    assert!(rejected.rejection.is_conflict);
    let reason = "Someone else changed Reviewer to Sam Potter.";
    assert_eq!(rejected.rejection.reason, reason);
    assert_eq!(in_jira(&setup).1, SAM);

    setup.store().retry_change(rejected.id).unwrap();
    sync(&mut syncer).await;
    assert!(is_settled(&setup));
    assert_eq!(
        in_jira(&setup),
        ("3".into(), json!(me().id), json!("Works"))
    );
}

#[tokio::test]
async fn fields_arrive_although_the_status_change_got_lost() {
    let (setup, mut syncer) = setup().await;
    change(&setup, to("3", vec![reviewer(sam()), notes("Works")]));
    // Jira never got the first attempt, and then someone else was faster.
    let attempt = "UPDATE changes SET may_have_arrived = 1";
    setup.connection().execute(attempt, []).unwrap();
    meanwhile(&setup, |issue| issue.status = "3".into());

    sync(&mut syncer).await;
    assert!(is_settled(&setup));
    assert_eq!(in_jira(&setup), ("3".into(), json!(SAM), json!("Works")));
}

#[tokio::test]
async fn a_filled_in_field_can_be_changed_again_before_the_sync() {
    let (setup, mut syncer) = setup().await;
    let assignee = filled(
        "assignee",
        "Assignee",
        FieldType::Person,
        FieldValue::People(vec![sam()]),
    );
    let fields = vec![reviewer(sam()), notes("Works"), assignee];
    change(&setup, to("3", fields));
    assert_eq!(setup.details("1").issue.assignee, Some(sam()));

    change(&setup, Edit::Assignee(Some(me())));
    let FilledField { field, value } = notes("Works well");
    let value = Some(value);
    change(&setup, Edit::Field(FieldEdit { field, value }));

    sync(&mut syncer).await;
    assert!(is_settled(&setup));
    assert_eq!(setup.jira().issues[0].assignee.as_deref(), Some(ME));
    assert_eq!(
        in_jira(&setup),
        ("3".into(), json!(SAM), json!("Works well"))
    );
}

#[tokio::test]
async fn a_refused_status_does_not_forget_what_jira_requires() {
    let (setup, mut syncer) = setup().await;
    let filled_in = |issue: &mut FakeIssue| issue.fields["customfield_8"] = json!("Works");
    change(&setup, to("3", vec![]));
    meanwhile(&setup, filled_in);
    sync(&mut syncer).await;
    let rejected = setup.store().changes().unwrap().rejected.remove(0);
    assert_eq!(rejected.rejection.reason, "Jira needs Reviewer for this.");

    // The issue meets one of the requirements now, but that can change.
    let saved: u32 = setup
        .connection()
        .query_row(
            "SELECT json_array_length(transitions, '$[2].fields') FROM issue_details",
            [],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(saved, 2);
    let done = setup.details("1").transitions.unwrap().remove(2);
    assert_eq!(done.fields.len(), 1);
}

#[tokio::test]
async fn a_status_offers_the_optional_fields_that_fettle_can_fill_in() {
    let custom = "com.atlassian.jira.plugin.system.customfieldtypes";
    let field = |name: &str, kind: &str| {
        json!({
            "name": name,
            "required": false,
            "operations": ["set"],
            "schema": { "type": "any", "custom": format!("{custom}:{kind}") },
        })
    };
    let mut default = field("Team", "textfield");
    default["required"] = true.into();
    default["hasDefaultValue"] = true.into();
    let (setup, mut syncer) = setup_with(json!({
        "customfield_7": field("Reviewer", "userpicker"),
        "customfield_8": field("Notes", "textfield"),
        "customfield_9": default,
        "customfield_10": { "name": "Checklist", "required": false, "operations": ["set"],
            "schema": { "type": "any", "custom": "com.example:checklist" } },
        "summary": { "name": "Summary", "required": false, "operations": ["set"],
            "schema": { "type": "string", "system": "summary" } },
        "assignee": { "name": "Assignee", "required": false, "operations": ["set"] },
    }))
    .await;

    let done = setup.details("1").transitions.unwrap().remove(2);
    assert!(!done.needs_input && done.fields.is_empty() && done.resolutions.is_empty());
    let optional = done.optional.unwrap();
    let names: Vec<_> = optional.iter().map(|form| &*form.field.name).collect();
    // The issue has an assignee already.
    assert_eq!(names, ["Notes", "Reviewer", "Team"]);
    assert!(optional.iter().all(|form| !form.is_required));

    change(&setup, to("3", vec![notes("Works")]));
    sync(&mut syncer).await;
    assert!(is_settled(&setup));
    assert_eq!(in_jira(&setup), ("3".into(), Value::Null, json!("Works")));
    // They have to come with the status, because the issue itself may not let anyone change them.
    assert_eq!(setup.jira().issues[0].version, 1);
}

#[tokio::test]
async fn asks_again_for_optional_fields_that_an_older_version_has_not_saved() {
    let (setup, mut syncer) = setup().await;
    let done = |setup: &Setup| setup.details("1").transitions.unwrap().remove(2);
    let older = "UPDATE issue_details SET transitions = json_remove(transitions, '$[2].optional')";
    assert_eq!(setup.connection().execute(older, []).unwrap(), 1);
    assert_eq!(done(&setup).optional, None);

    meanwhile(&setup, |_| {});
    sync(&mut syncer).await;
    assert!(done(&setup).has_unknown_form);
    load_all(&mut syncer, None).await;
    assert_eq!(done(&setup).optional, Some(Vec::new()));
    assert_eq!(done(&setup).fields.len(), 2);
}

/// Fettle has begun to send the first change, but Jira never got it.
fn lose_attempt(setup: &Setup) {
    let attempt = "UPDATE changes SET may_have_arrived = 1";
    setup.connection().execute(attempt, []).unwrap();
}

#[tokio::test]
async fn a_newer_status_does_not_hide_that_the_fields_of_a_refused_one_are_missing() {
    let (setup, mut syncer) = setup().await;
    change(&setup, to("3", vec![reviewer(sam())]));
    lose_attempt(&setup);
    change(&setup, to("2", vec![]));
    setup.change(|jira| jira.refusal = Some("Not today"));
    sync(&mut syncer).await;

    let rejected = setup.store().changes().unwrap().rejected;
    let edits: Vec<_> = rejected.iter().map(|change| &change.edit).collect();
    assert_eq!(
        edits,
        [&to("3", vec![reviewer(sam())]), &to("2", vec![])],
        "{rejected:?}"
    );
    assert_eq!(rejected[0].before, Some(to("1", vec![])));

    // Another decision about the status does not replace the reviewer either.
    setup.change(|jira| jira.refusal = None);
    change(&setup, to("2", vec![]));
    sync(&mut syncer).await;
    assert_eq!(in_jira(&setup), ("2".into(), Value::Null, Value::Null));
    let rejected = setup.store().changes().unwrap().rejected;
    assert_eq!(rejected.len(), 1);
    assert_eq!(rejected[0].edit, to("3", vec![reviewer(sam())]));

    // One with another reviewer does.
    change(&setup, to("3", vec![reviewer(me()), notes("Works")]));
    sync(&mut syncer).await;
    assert!(is_settled(&setup));
}

#[tokio::test]
async fn fields_that_have_arrived_are_no_conflict_for_a_newer_status() {
    let (setup, mut syncer) = setup().await;
    let first = to("3", vec![reviewer(sam()), notes("Works")]);
    change(&setup, first.clone());
    setup.change(|jira| jira.loses_responses = true);
    restart_and_sync(&setup).await;
    setup.change(|jira| jira.loses_responses = false);
    change(&setup, to("2", vec![]));
    sync(&mut syncer).await;
    assert!(is_settled(&setup));
    assert_eq!(in_jira(&setup), ("2".into(), json!(SAM), json!("Works")));

    // Something in Jira has moved the issue on in the meantime.
    meanwhile(&setup, |issue| {
        issue.status = "1".into();
        issue.fields = json!({});
    });
    sync(&mut syncer).await;
    change(&setup, first);
    setup.change(|jira| jira.loses_responses = true);
    restart_and_sync(&setup).await;
    setup.change(|jira| jira.loses_responses = false);
    change(&setup, to("1", vec![]));
    meanwhile(&setup, |issue| issue.status = "2".into());
    sync(&mut syncer).await;
    let rejected = setup.store().changes().unwrap().rejected;
    let edits: Vec<_> = rejected.iter().map(|change| &change.edit).collect();
    assert_eq!(edits, [&to("1", vec![])]);
}

#[tokio::test]
async fn a_newer_status_keeps_what_its_own_fields_contained() {
    let (setup, mut syncer) = setup().await;
    meanwhile(&setup, |issue| {
        issue.fields["customfield_8"] = json!("Old");
    });
    sync(&mut syncer).await;
    change(&setup, to("3", vec![reviewer(sam())]));
    lose_attempt(&setup);
    // The form was opened while the first change was still on the screen.
    let before = to("3", vec![reviewer(sam()), notes("Old")]);
    let newer = to("2", vec![reviewer(me()), notes("New")]);
    setup.store().change_from("1", newer, Some(before)).unwrap();
    setup.change(|jira| jira.forbidden_status = Some("3"));
    sync(&mut syncer).await;

    assert!(is_settled(&setup));
    assert_eq!(in_jira(&setup), ("2".into(), json!(me().id), json!("New")));
}

#[tokio::test]
async fn trying_again_only_replaces_what_the_user_knows_about() {
    let (setup, mut syncer) = setup().await;
    let rejected = |setup: &Setup| setup.store().changes().unwrap().rejected.remove(0);
    setup.change(|jira| jira.refusal = Some("Not today"));
    change(&setup, to("3", vec![reviewer(me()), notes("Works")]));
    sync(&mut syncer).await;
    setup.change(|jira| jira.refusal = None);
    // The message says nothing about this.
    meanwhile(&setup, |issue| {
        issue.status = "2".into();
        issue.fields["customfield_7"] = json!({ "accountId": SAM, "displayName": "Sam Potter" });
        issue.fields["customfield_8"] = json!("Leaks");
    });
    sync(&mut syncer).await;

    for news in [
        "Someone else changed the status to In Progress.",
        "Someone else changed Reviewer to Sam Potter.",
        "Someone else changed Notes to Leaks.",
    ] {
        setup.store().retry_change(rejected(&setup).id).unwrap();
        sync(&mut syncer).await;
        assert_eq!(rejected(&setup).rejection.reason, news);
        assert_eq!(in_jira(&setup), ("2".into(), json!(SAM), json!("Leaks")));
    }
    setup.store().retry_change(rejected(&setup).id).unwrap();
    sync(&mut syncer).await;
    assert!(is_settled(&setup));
    let own = ("3".into(), json!(me().id), json!("Works"));
    assert_eq!(in_jira(&setup), own);
}

#[tokio::test]
async fn a_rejected_status_knows_what_the_user_has_done_since() {
    let (setup, mut syncer) = setup().await;
    setup.change(|jira| jira.refusal = Some("Not today"));
    change(&setup, to("3", vec![reviewer(sam()), notes("Works")]));
    sync(&mut syncer).await;
    setup.change(|jira| jira.refusal = None);
    change(&setup, to("2", vec![reviewer(me())]));
    sync(&mut syncer).await;

    let id = setup.store().changes().unwrap().rejected[0].id;
    setup.store().retry_change(id).unwrap();
    sync(&mut syncer).await;
    assert!(is_settled(&setup));
    assert_eq!(in_jira(&setup), ("3".into(), json!(SAM), json!("Works")));
}

#[tokio::test]
async fn a_conflict_only_covers_the_value_that_it_names() {
    let (setup, mut syncer) = setup().await;
    let mut newer = setup.store().issue("1").unwrap().unwrap();
    change(&setup, to("3", vec![reviewer(me())]));
    let review_by = |id: &str, name: &str| {
        meanwhile(&setup, |issue| {
            issue.fields["customfield_7"] = json!({ "accountId": id, "displayName": name });
        });
    };
    review_by(SAM, "Sam Potter");
    // Another load has already saved what comes after that.
    newer.issue.updated += SignedDuration::from_hours(1);
    let kim = Person {
        id: "kim".into(),
        name: "Kim Lee".into(),
        ..sam()
    };
    newer.content.as_mut().unwrap().fields = Some(vec![reviewer(kim)]);
    setup.store().save_issues(&[newer]).unwrap();
    sync(&mut syncer).await;

    let rejected = || setup.store().changes().unwrap().rejected.remove(0);
    let news = "Someone else changed Reviewer to Sam Potter.";
    assert_eq!(rejected().rejection.reason, news);
    review_by("kim", "Kim Lee");
    setup.store().retry_change(rejected().id).unwrap();
    sync(&mut syncer).await;
    let news = "Someone else changed Reviewer to Kim Lee.";
    assert_eq!(rejected().rejection.reason, news);
}

#[tokio::test]
async fn trying_again_does_not_vanish_after_the_user_has_done_it_by_hand() {
    let (setup, mut syncer) = setup().await;
    let rejected = |setup: &Setup| setup.store().changes().unwrap().rejected.remove(0);
    let works = || to("3", vec![reviewer(me()), notes("Works")]);
    setup.change(|jira| jira.refusal = Some("Not today"));
    change(&setup, works());
    sync(&mut syncer).await;
    setup.change(|jira| jira.refusal = None);
    let id = rejected(&setup).id;
    // The user does the same by hand. The rejection stays, because it contains a text.
    change(&setup, works());
    sync(&mut syncer).await;
    meanwhile(&setup, |issue| {
        issue.fields["customfield_8"] = json!("Leaks")
    });
    sync(&mut syncer).await;

    // "Edit" sends the same with what the user knows, like the form does.
    let RejectedChange { edit, before, .. } = rejected(&setup);
    setup.store().change_from("1", edit, before).unwrap();
    assert_eq!(setup.store().changes().unwrap().waiting, 1);
    let undo = "DELETE FROM changes WHERE rejection IS NULL";
    setup.connection().execute(undo, []).unwrap();

    setup.store().retry_change(id).unwrap();
    sync(&mut syncer).await;
    let news = "Someone else changed Notes to Leaks.";
    assert_eq!(rejected(&setup).rejection.reason, news);
}

#[tokio::test]
async fn outdated_details_do_not_tell_what_jira_has() {
    let (setup, mut syncer) = setup().await;
    let works = || to("3", vec![reviewer(me()), notes("Works")]);
    setup.change(|jira| jira.refusal = Some("Not today"));
    change(&setup, works());
    sync(&mut syncer).await;
    setup.change(|jira| jira.refusal = None);
    change(&setup, works());
    sync(&mut syncer).await;
    // A list only brings the row of the issue.
    let mut row = setup.store().issue("1").unwrap().unwrap();
    row.issue.updated += SignedDuration::from_hours(1);
    row.details_from = None;
    setup.store().save_issues(&[row]).unwrap();

    change(&setup, to("2", vec![]));
    let changes = setup.store().changes().unwrap();
    assert_eq!((changes.waiting, changes.rejected.len()), (1, 1));
    let undo = "DELETE FROM changes WHERE rejection IS NULL";
    setup.connection().execute(undo, []).unwrap();
    setup.store().retry_change(changes.rejected[0].id).unwrap();
    assert_eq!(setup.store().changes().unwrap().waiting, 1);
}

#[tokio::test]
async fn trying_again_does_not_vanish_behind_another_attempt() {
    let (setup, mut syncer) = setup().await;
    let works = || to("3", vec![reviewer(me()), notes("Works")]);
    setup.change(|jira| jira.refusal = Some("Not today"));
    change(&setup, works());
    sync(&mut syncer).await;
    setup.change(|jira| jira.refusal = None);
    change(&setup, works());
    sync(&mut syncer).await;
    meanwhile(&setup, |issue| {
        issue.status = "1".into();
        issue.fields["customfield_8"] = json!("Leaks");
    });
    sync(&mut syncer).await;
    change(&setup, to("3", vec![]));
    lose_attempt(&setup);

    let id = setup.store().changes().unwrap().rejected[0].id;
    setup.store().retry_change(id).unwrap();
    assert_eq!(setup.store().changes().unwrap().waiting, 2);
}

#[tokio::test]
async fn trying_a_text_again_keeps_a_newer_one_of_a_status_and_a_newer_decision_to_empty_it() {
    let emptied = Edit::Field(FieldEdit {
        field: notes("").field,
        value: None,
    });
    for (newer, expected) in [
        (
            to("3", vec![reviewer(me()), notes("Newer")]),
            json!("Newer"),
        ),
        (emptied, Value::Null),
    ] {
        let (setup, mut syncer) = setup().await;
        change(&setup, Edit::from(&notes("Old")));
        sync(&mut syncer).await;
        setup.change(|jira| jira.refusal = Some("Not today"));
        change(&setup, Edit::from(&notes("Refused")));
        sync(&mut syncer).await;
        setup.change(|jira| jira.refusal = None);
        change(&setup, newer);

        let id = setup.store().changes().unwrap().rejected[0].id;
        let again = setup.store().retry_change(id);
        assert!(matches!(again, Err(StoreError::TextWaiting)));
        sync(&mut syncer).await;
        assert_eq!(in_jira(&setup).2, expected);
        assert_eq!(setup.store().changes().unwrap().rejected.len(), 1);
    }
}

#[tokio::test]
async fn trying_a_status_again_keeps_a_newer_text_that_still_waits() {
    let older = || to("3", vec![reviewer(me()), notes("Older")]);
    for (newer, is_kept) in [
        (to("2", vec![notes("Newer")]), true),
        (Edit::from(&notes("Newer")), true),
        // Nothing gets lost here, so the latest choice wins.
        (to("2", vec![notes("Older")]), false),
        (to("2", vec![reviewer(sam())]), false),
    ] {
        for was_attempted in [false, true] {
            let (setup, mut syncer) = setup().await;
            setup.change(|jira| jira.refusal = Some("Not today"));
            change(&setup, older());
            sync(&mut syncer).await;
            setup.change(|jira| jira.refusal = None);
            change(&setup, newer.clone());
            if was_attempted {
                lose_attempt(&setup);
            }

            let before = setup.store().changes().unwrap();
            let id = before.rejected[0].id;
            // Editing it would send it in place of the newer one as well.
            let editable = setup.store().expect_editable(id);
            assert_eq!(editable.is_err(), is_kept, "{newer:?}");
            let again = setup.store().retry_change(id);
            if is_kept {
                assert!(matches!(again, Err(StoreError::TextWaiting)), "{newer:?}");
                assert_eq!(setup.store().changes().unwrap(), before);
                sync(&mut syncer).await;
                assert_eq!(in_jira(&setup).2, json!("Newer"));
            } else {
                again.unwrap();
                sync(&mut syncer).await;
                assert!(is_settled(&setup), "{newer:?}");
                assert_eq!(in_jira(&setup), ("3".into(), json!(ME), json!("Older")));
            }
        }
    }
}

#[tokio::test]
async fn trying_a_status_without_fields_again_does_not_vanish() {
    let (setup, _) = setup().await;
    setup.store().change("1", to("2", vec![])).unwrap();
    // It had arrived, but Fettle has given it up. Then someone else has moved the issue back.
    let given_up = "UPDATE changes SET before = edit, rejection = ?1";
    let rejection = json!({ "reason": "No answer", "isConflict": false }).to_string();
    setup.connection().execute(given_up, [rejection]).unwrap();

    let id = setup.store().changes().unwrap().rejected[0].id;
    setup.store().retry_change(id).unwrap();
    assert_eq!(setup.store().changes().unwrap().waiting, 1);
    // Another choice and back again is no undo, because Jira never had it.
    let pick = |id: &str, seen: &str| {
        let before = Some(to(seen, vec![]));
        let edit = to(id, vec![]);
        setup.store().change_from("1", edit, before).unwrap();
    };
    pick("1", "2");
    pick("2", "1");
    assert_eq!(setup.store().changes().unwrap().waiting, 1);
    // Taking back what is not sent yet still leaves nothing to do.
    let undo = "DELETE FROM changes";
    setup.connection().execute(undo, []).unwrap();
    pick("2", "1");
    pick("1", "2");
    assert!(is_settled(&setup));
}

/// Finishes the issue with this resolution.
fn finish(id: &str, name: &str) -> Edit {
    Edit::Status(NewStatus {
        resolution: Some(Resolution {
            id: id.into(),
            name: name.into(),
        }),
        ..status("3").into()
    })
}

fn resolution(setup: &Setup) -> Value {
    setup.jira().issues[0].fields["resolution"]["name"].clone()
}

#[tokio::test]
async fn a_second_resolution_replaces_the_first_one_after_a_lost_attempt() {
    for has_arrived in [true, false] {
        let (setup, mut syncer) = setup_with(Value::Null).await;
        change(&setup, finish("7", "Fixed"));
        if has_arrived {
            setup.change(|jira| jira.loses_responses = true);
            restart_and_sync(&setup).await;
            setup.change(|jira| jira.loses_responses = false);
            assert_eq!(resolution(&setup), "Fixed");
        } else {
            lose_attempt(&setup);
        }
        change(&setup, to("2", vec![]));
        change(&setup, finish("8", "Duplicate"));

        sync(&mut syncer).await;
        assert!(is_settled(&setup));
        assert_eq!(setup.jira().issues[0].status, "3");
        assert_eq!(resolution(&setup), "Duplicate");
    }
}

#[tokio::test]
async fn an_issue_only_keeps_the_resolution_that_it_still_has() {
    for has_unsent_status in [false, true] {
        keeps_only_its_resolution(has_unsent_status).await;
    }
}

async fn keeps_only_its_resolution(has_unsent_status: bool) {
    let (setup, mut syncer) = setup_with(Value::Null).await;
    let first = setup.jira().issues[0].status.clone();
    let fixed = finish("7", "Fixed");
    let Edit::Status(NewStatus {
        resolution: kept, ..
    }) = fixed.clone()
    else {
        unreachable!()
    };
    let shown = if has_unsent_status {
        change(&setup, to("2", vec![]));
        "2"
    } else {
        &first
    };
    let before = Edit::Status(NewStatus {
        resolution: kept,
        ..status(shown).into()
    });
    let mut store = setup.store();
    let account = store.sync_state().unwrap().unwrap().account;
    let edit = IssueEdit {
        id: "1".into(),
        edit: fixed,
        before: Some(before),
    };
    store.change_issues_for(&account, vec![edit]).unwrap();
    meanwhile(&setup, |issue| {
        issue.fields["resolution"] = json!({ "id": "8", "name": "Duplicate" });
    });
    sync(&mut syncer).await;
    let rejected = setup.store().changes().unwrap().rejected.remove(0);
    let news = "The issue already has the resolution Duplicate.";
    assert_eq!(rejected.rejection.reason, news);
    assert!(rejected.rejection.is_conflict);
    assert_eq!(setup.jira().issues[0].status, first);

    // Now the user knows it.
    setup.store().retry_change(rejected.id).unwrap();
    sync(&mut syncer).await;
    assert!(is_settled(&setup));
    assert_eq!(setup.jira().issues[0].status, "3");
    assert_eq!(resolution(&setup), "Fixed");
}

#[tokio::test]
async fn a_resolution_never_silently_replaces_the_one_of_someone_else() {
    let (setup, mut syncer) = setup_with(Value::Null).await;
    change(&setup, finish("8", "Duplicate"));
    meanwhile(&setup, |issue| {
        issue.status = "3".into();
        issue.fields["resolution"] = json!({ "id": "7", "name": "Fixed" });
    });
    sync(&mut syncer).await;
    let rejected = || setup.store().changes().unwrap().rejected.remove(0);
    let news = "The issue already has the resolution Fixed.";
    assert_eq!(rejected().rejection.reason, news);
    assert!(rejected().rejection.is_conflict);
    assert_eq!(resolution(&setup), "Fixed");

    // Jira can refuse to change it afterwards.
    setup.change(|jira| jira.refusal = Some("Not on the screen"));
    setup.store().retry_change(rejected().id).unwrap();
    sync(&mut syncer).await;
    assert_eq!(rejected().rejection.reason, "Not on the screen");

    setup.change(|jira| jira.refusal = None);
    setup.store().retry_change(rejected().id).unwrap();
    sync(&mut syncer).await;
    assert!(is_settled(&setup));
    assert_eq!(resolution(&setup), "Duplicate");
}
