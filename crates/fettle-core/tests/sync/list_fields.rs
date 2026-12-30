//! Fields that the user has chosen for lists, from a simulated Jira.

use fettle_core::{
    change::{Edit, EntriesEdit, FieldEdit},
    fields::{Choice, Field, FieldType, FieldValue, ListValues},
    issue::Person,
    sync::Syncer,
};
use jiff::{SignedDuration, Timestamp};
use serde_json::{Value, json};

use crate::{
    fake_jira::{FakeFilter, FakeIssue, FakeJira, ME, SAM, Setup, me, mine, sam},
    lists::{chosen, load_all, project, someone_elses},
    sync,
};

const REVIEWER: &str = "customfield_7";
const POINTS: &str = "customfield_8";

fn reviewed_by(id: &str) -> Value {
    json!({ REVIEWER: [{ "accountId": id, "displayName": "Sam Potter" }], POINTS: null })
}

/// One issue of the user and two of others in a chosen project. Nobody reviews the last one.
async fn loaded() -> (Setup, Syncer) {
    let (setup, mut syncer) = chosen(FakeJira {
        issues: vec![
            FakeIssue {
                fields: reviewed_by(SAM),
                ..mine(1)
            },
            FakeIssue {
                fields: reviewed_by(SAM),
                ..someone_elses(2)
            },
            // Jira leaves out fields that the project does not have.
            someone_elses(3),
        ],
        custom_fields: vec![
            (REVIEWER, "Reviewer", "multiuserpicker"),
            (POINTS, "Story points", "float"),
            ("customfield_9", "Notes", "textarea"),
        ],
        fields_of_project: vec![POINTS],
        ..Default::default()
    })
    .await;
    load_all(&mut syncer, None).await;
    setup.change(|_| {});
    (setup, syncer)
}

fn values(setup: &Setup) -> Vec<ListValues> {
    let saved = setup.saved().into_iter();
    saved.map(|issue| issue.fields.others).collect()
}

fn reviewer(value: Option<&[Person]>) -> ListValues {
    let value = value.map(|people| FieldValue::People(people.to_vec()));
    ListValues::from([(REVIEWER.to_owned(), value)])
}

fn choose(setup: &Setup, id: &str, is_chosen: bool) {
    let changed = setup.store().choose_field(id, is_chosen).unwrap();
    assert!(changed.projects);
}

#[tokio::test]
async fn offers_the_fields_that_fit_into_a_list() {
    let (setup, _) = loaded().await;
    choose(&setup, POINTS, true);

    let fields = setup.store().list_fields().unwrap();
    let fields: Vec<_> = fields
        .iter()
        .map(|choice| {
            let project = choice.field.project_id.as_deref();
            (&*choice.field.field.name, project, choice.is_chosen)
        })
        .collect();
    assert_eq!(
        fields,
        [
            ("Parent", None, false),
            ("Reviewer", None, false),
            ("Story points", Some("10"), true),
        ]
    );
}

#[tokio::test]
async fn a_chosen_field_loads_once_for_all_issues() {
    let (setup, mut syncer) = loaded().await;
    choose(&setup, REVIEWER, true);

    // The page of the user's own issue has it already.
    let unknown = ListValues::new();
    assert_eq!(
        values(&setup),
        [reviewer(Some(&[sam()])), unknown.clone(), unknown]
    );

    load_all(&mut syncer, None).await;
    assert_eq!(setup.jira().loaded, ["2", "3"]);
    let expected = [
        reviewer(Some(&[sam()])),
        reviewer(Some(&[sam()])),
        reviewer(None),
    ];
    assert_eq!(values(&setup), expected);

    setup.change(|_| {});
    syncer.begin_round();
    load_all(&mut syncer, Some(&project())).await;
    assert!(setup.jira().loaded.is_empty());
}

#[tokio::test]
async fn a_field_of_one_project_is_known_to_be_empty_in_all_others() {
    let (setup, mut syncer) = chosen(FakeJira {
        issues: vec![
            FakeIssue {
                fields: json!({ "project": { "id": "10", "key": "DEMO", "name": "Demo" } }),
                ..someone_elses(1)
            },
            FakeIssue {
                fields: json!({ "project": { "id": "11", "key": "TEA", "name": "Tea shop" } }),
                ..someone_elses(2)
            },
        ],
        filters: vec![FakeFilter {
            id: 100,
            name: "All",
            is_favourite: false,
            jql: "",
            issues: vec![1, 2],
        }],
        custom_fields: vec![(POINTS, "Story points", "float")],
        fields_of_project: vec![POINTS],
        ..Default::default()
    })
    .await;
    setup.store().choose_filter("100", "All", true).unwrap();
    load_all(&mut syncer, None).await;

    choose(&setup, POINTS, true);

    let empty = ListValues::from([(POINTS.into(), None)]);
    assert_eq!(values(&setup), [ListValues::new(), empty]);
}

#[tokio::test]
async fn a_removed_field_is_loaded_again_when_it_comes_back() {
    let (setup, mut syncer) = loaded().await;
    choose(&setup, REVIEWER, true);
    load_all(&mut syncer, None).await;
    choose(&setup, REVIEWER, false);
    assert_eq!(values(&setup), vec![ListValues::new(); 3]);
    load_all(&mut syncer, None).await;

    setup.change(|jira| jira.issues[2].fields = reviewed_by(SAM));
    choose(&setup, REVIEWER, true);
    load_all(&mut syncer, None).await;

    assert_eq!(values(&setup), vec![reviewer(Some(&[sam()])); 3]);
}

#[tokio::test]
async fn an_update_of_an_issue_brings_its_chosen_fields() {
    let (setup, mut syncer) = loaded().await;
    choose(&setup, REVIEWER, true);
    load_all(&mut syncer, None).await;

    setup.change(|jira| {
        for issue in &mut jira.issues[..2] {
            issue.fields = json!({ REVIEWER: null });
            issue.version += 1;
            issue.changed = true;
        }
    });
    sync(&mut syncer).await;
    syncer.begin_round();
    load_all(&mut syncer, Some(&project())).await;

    assert_eq!(values(&setup), vec![reviewer(None); 3]);
}

#[tokio::test]
async fn lists_show_a_change_of_a_chosen_field_before_and_after_it_is_sent() {
    let (setup, mut syncer) = loaded().await;
    choose(&setup, REVIEWER, true);
    choose(&setup, POINTS, true);
    load_all(&mut syncer, None).await;

    let field = |id: &str, kind| Field {
        id: id.into(),
        name: "Field".into(),
        kind,
    };
    let add_me = Edit::Entries(EntriesEdit {
        field: field(REVIEWER, FieldType::People),
        added: vec![Choice::from(me())],
        removed: Vec::new(),
    });
    let points = FieldValue::Number(3.into());
    let set_points = Edit::Field(FieldEdit {
        field: field(POINTS, FieldType::Number),
        value: Some(points.clone()),
    });
    setup.store().change("2", add_me).unwrap();
    setup.store().change("2", set_points).unwrap();

    let expected = ListValues::from([
        (REVIEWER.into(), Some(FieldValue::People(vec![sam(), me()]))),
        (POINTS.into(), Some(points)),
    ]);
    assert_eq!(values(&setup)[1], expected);

    syncer.sync().await.unwrap();
    assert_eq!(setup.store().changes().unwrap().waiting, 0);
    let people = &setup.jira().issues[1].fields[REVIEWER];
    assert_eq!(people[1]["accountId"], ME);
    assert_eq!(values(&setup)[1], expected);
}

const FLAG: &str = "customfield_10";

fn flagged() -> Value {
    json!({ FLAG: [{ "id": "10019", "value": "Hindernis" }] })
}

fn is_flagged(setup: &Setup) -> Vec<bool> {
    let saved = setup.saved().into_iter();
    saved.map(|issue| issue.is_flagged).collect()
}

/// One flagged issue of the user, a flagged one of someone else, and one that is not flagged.
async fn with_flags() -> (Setup, Syncer) {
    let (setup, mut syncer) = chosen(FakeJira {
        issues: vec![
            FakeIssue {
                fields: flagged(),
                ..mine(1)
            },
            FakeIssue {
                fields: flagged(),
                ..someone_elses(2)
            },
            FakeIssue {
                fields: json!({ "customfield_11": [{ "id": "10020", "value": "Kitchen" }] }),
                ..someone_elses(3)
            },
        ],
        custom_fields: vec![
            (FLAG, "Markiert", "multicheckboxes"),
            // Anyone can add a field with other checkboxes.
            ("customfield_11", "Rooms", "multicheckboxes"),
        ],
        flag: Some(FLAG),
        ..Default::default()
    })
    .await;
    load_all(&mut syncer, None).await;
    (setup, syncer)
}

#[tokio::test]
async fn every_list_knows_which_issues_are_flagged() {
    let (setup, mut syncer) = with_flags().await;
    assert_eq!(is_flagged(&setup), [true, true, false]);
    assert!(setup.details("1").issue.is_flagged);

    // Showing the field in lists and removing it again must not lose the flags.
    choose(&setup, FLAG, true);
    choose(&setup, FLAG, false);
    assert_eq!(is_flagged(&setup), [true, true, false]);

    setup.change(|jira| {
        jira.issues[1].fields = json!({ FLAG: null });
        jira.issues[2].fields = flagged();
        for issue in &mut jira.issues[1..] {
            issue.version += 1;
            issue.changed = true;
        }
    });
    syncer.begin_round();
    load_all(&mut syncer, Some(&project())).await;
    assert_eq!(is_flagged(&setup), [true, false, true]);
}

#[tokio::test]
async fn flags_arrive_in_a_database_that_was_filled_without_them() {
    // Old enough to be no news again in the next round.
    let created = Timestamp::now() - SignedDuration::from_hours(2);
    let commented = json!({
        "id": "5", "by": SAM, "created": created.to_string(),
        "body": { "type": "doc", "content": [] },
    });
    // Only the inbox has the last one.
    let (setup, mut syncer) = chosen(FakeJira {
        issues: vec![
            FakeIssue {
                fields: flagged(),
                ..mine(1)
            },
            FakeIssue {
                fields: flagged(),
                ..someone_elses(2)
            },
            FakeIssue {
                fields: flagged(),
                project: 11,
                comments: vec![commented],
                is_watched: true,
                changed: true,
                ..someone_elses(3)
            },
        ],
        custom_fields: vec![(FLAG, "Markiert", "multicheckboxes")],
        ..Default::default()
    })
    .await;
    load_all(&mut syncer, None).await;
    assert_eq!(is_flagged(&setup), [false; 3]);
    let sql = "DELETE FROM issue_details WHERE issue_id = '3'";
    setup.connection().execute(sql, []).unwrap();

    setup.change(|jira| {
        jira.flag = Some(FLAG);
        jira.missing_details = Some(3);
    });
    let mut syncer = setup.syncer();
    sync(&mut syncer).await;
    let changed = load_all(&mut syncer, None).await;
    assert_eq!(is_flagged(&setup), [true, true, false]);
    // Its page may be open, and had the value already.
    assert!(changed.issues.contains("1"));

    // Jira had left out the last one by mistake, which must not remove its news.
    setup.change(|jira| jira.missing_details = None);
    sync(&mut syncer).await;
    load_all(&mut syncer, None).await;
    assert_eq!(is_flagged(&setup), [true; 3]);
    assert_eq!(setup.store().inbox().unwrap().len(), 1);

    // Nobody hears about a removed flag, but the inbox shows it.
    setup.change(|jira| {
        jira.issues[2].fields = json!({ FLAG: null });
        jira.issues[2].version += 1;
        jira.issues[2].changed = true;
    });
    sync(&mut syncer).await;
    load_all(&mut syncer, None).await;
    assert_eq!(is_flagged(&setup), [true, true, false]);
}
