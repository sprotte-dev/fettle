//! Status changes together with the fields that Jira requires for them.

use fettle_core::{
    change::{Edit, FieldEdit, NewStatus},
    fields::{Field, FieldType, FieldValue, FilledField},
    issue::Person,
    sync::Syncer,
};
use serde_json::{Value, json};

use crate::{
    fake_jira::{FakeIssue, FakeJira, ME, SAM, Setup, me, mine, sam, status},
    lists::load_all,
    sync,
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
