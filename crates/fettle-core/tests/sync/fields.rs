//! Fields that a team has added, from a simulated Jira.

use fettle_core::{
    change::{Changes, Edit, EntriesEdit, FieldEdit},
    fields::{Choice, Field, FieldTab, FieldType, FieldValue, FilledField},
    issue::Person,
    jira::JiraError,
    store::Changed,
    sync::lookup::Login,
};
use serde_json::{Value, json};

use crate::{
    fake_jira::{FakeIssue, FakeJira, ME, SAM, Setup, TABS, me, mine, sam},
    sync,
};

async fn with_reviewer() -> Setup {
    Setup::new(FakeJira {
        issues: vec![FakeIssue {
            fields: json!({
                "customfield_7": { "accountId": SAM, "displayName": "Sam Potter" },
                "customfield_8": null,
            }),
            ..mine(1)
        }],
        custom_fields: vec![
            ("customfield_7", "Reviewer", "userpicker"),
            ("customfield_8", "Severity", "select"),
        ],
        ..Default::default()
    })
    .await
}

fn filled(setup: &Setup) -> Option<Vec<FilledField>> {
    setup.details("1").content.unwrap().fields
}

#[tokio::test]
async fn a_sync_loads_filled_fields_and_opening_the_issue_tells_the_others() {
    let setup = with_reviewer().await;
    let mut syncer = setup.syncer();
    sync(&mut syncer).await;

    let fields = filled(&setup).unwrap();
    assert_eq!(fields.len(), 1);
    assert_eq!(fields[0].field.name, "Reviewer");
    assert_eq!(fields[0].value, FieldValue::People(vec![sam()]));
    assert_eq!(setup.details("1").content.unwrap().form, None);

    let loaded = syncer.login().unwrap().issue("1").await.unwrap();
    loaded.save(&mut setup.store()).unwrap();
    let form = setup.details("1").content.unwrap().form.unwrap();
    let names: Vec<_> = form.fields.iter().map(|field| &field.field.name).collect();
    assert_eq!(names, ["Reviewer", "Severity"]);
}

#[tokio::test]
async fn loads_the_fields_of_issues_that_an_older_version_has_saved() {
    let setup = with_reviewer().await;
    let mut syncer = setup.syncer();
    sync(&mut syncer).await;
    setup
        .connection()
        .execute(
            "UPDATE issue_details SET content = json_remove(content, '$.fields', '$.form')",
            [],
        )
        .unwrap();
    assert_eq!(filled(&setup), None);

    // Nothing has changed in Jira.
    setup.change(|_| {});
    sync(&mut syncer).await;

    assert_eq!(filled(&setup).unwrap().len(), 1);
}

async fn with_reviewers() -> Setup {
    let kind = json!({ "id": "1", "name": "Task", "subtask": false });
    let project = json!({ "id": "10", "key": "DEMO", "name": "Demo" });
    Setup::new(FakeJira {
        issues: vec![FakeIssue {
            fields: json!({
                "issuetype": kind, "project": project,
                "customfield_7": [{ "accountId": SAM, "displayName": "Sam Potter" }],
                "customfield_8": { "id": "2", "value": "Option 2" },
            }),
            ..mine(1)
        }],
        custom_fields: vec![
            ("customfield_7", "Reviewers", "multiuserpicker"),
            ("customfield_8", "Severity", "select"),
        ],
        ..Default::default()
    })
    .await
}

fn reviewers(added: &[Person], removed: &[Person]) -> Edit {
    let entries = |people: &[Person]| people.iter().cloned().map(Choice::from).collect();
    Edit::Entries(EntriesEdit {
        field: Field {
            id: "customfield_7".into(),
            name: "Reviewers".into(),
            kind: FieldType::People,
        },
        added: entries(added),
        removed: entries(removed),
    })
}

fn severity(id: Option<&str>) -> Edit {
    let choice = |id: &str| Choice {
        id: id.into(),
        name: format!("Option {id}"),
    };
    Edit::Field(FieldEdit {
        field: Field {
            id: "customfield_8".into(),
            name: "Severity".into(),
            kind: FieldType::Choice,
        },
        value: id.map(|id| FieldValue::Choices(vec![choice(id)])),
    })
}

fn value(setup: &Setup, id: &str) -> Option<FieldValue> {
    let mut fields = filled(setup).unwrap().into_iter();
    fields
        .find(|filled| filled.field.id == id)
        .map(|filled| filled.value)
}

fn in_jira(setup: &Setup, id: &str) -> Value {
    setup.jira().issues[0].fields[id].clone()
}

#[tokio::test]
async fn an_added_reviewer_shows_at_once_and_keeps_those_of_others() {
    let setup = with_reviewers().await;
    let mut syncer = setup.syncer();
    sync(&mut syncer).await;

    setup.store().change("1", reviewers(&[me()], &[])).unwrap();
    let both = Some(FieldValue::People(vec![sam(), me()]));
    let named = |value: Option<FieldValue>| value.map(|value| format!("{value:?}"));
    assert_eq!(named(value(&setup, "customfield_7")), named(both));

    // Someone else has replaced Sam meanwhile.
    setup.change(|jira| {
        jira.issues[0].fields["customfield_7"] = json!([{ "accountId": "alex" }]);
    });
    syncer.sync().await.unwrap();

    let people = in_jira(&setup, "customfield_7");
    assert_eq!(people.as_array().unwrap().len(), 2);
    assert_eq!(people[1]["accountId"], ME);
    assert_eq!(setup.store().changes().unwrap(), Changes::default());

    setup.store().change("1", reviewers(&[], &[me()])).unwrap();
    syncer.sync().await.unwrap();
    assert_eq!(
        in_jira(&setup, "customfield_7").as_array().unwrap().len(),
        1
    );
}

#[tokio::test]
async fn a_chosen_value_never_silently_replaces_the_one_of_someone_else() {
    let setup = with_reviewers().await;
    let mut syncer = setup.syncer();
    sync(&mut syncer).await;

    setup.store().change("1", severity(Some("3"))).unwrap();
    setup.store().change("1", severity(Some("1"))).unwrap();
    assert_eq!(setup.store().changes().unwrap().waiting, 1);
    syncer.sync().await.unwrap();
    assert_eq!(in_jira(&setup, "customfield_8")["id"], "1");

    setup.store().change("1", severity(None)).unwrap();
    assert_eq!(value(&setup, "customfield_8"), None);
    setup.change(|jira| {
        jira.issues[0].fields["customfield_8"] = json!({ "id": "4", "value": "Option 4" });
    });
    syncer.sync().await.unwrap();

    let changes = setup.store().changes().unwrap();
    let rejection = &changes.rejected[0].rejection;
    assert!(rejection.is_conflict);
    assert_eq!(
        rejection.reason,
        "Someone else changed Severity to Option 4."
    );
    setup.store().retry_change(changes.rejected[0].id).unwrap();
    syncer.sync().await.unwrap();
    assert_eq!(in_jira(&setup, "customfield_8"), Value::Null);
    assert_eq!(value(&setup, "customfield_8"), None);
}

#[tokio::test]
async fn an_issue_that_was_never_opened_knows_its_fields_from_others_like_it() {
    let setup = with_reviewers().await;
    let mut syncer = setup.syncer();
    sync(&mut syncer).await;
    assert_eq!(
        setup.store().field_options("1", "customfield_8").unwrap(),
        None
    );

    syncer.begin_round();
    while syncer.load_next(&[]).await.unwrap() {}
    let asked = setup.requests_to("/rest/api/3/issue/1").await;
    syncer.begin_round();
    while syncer.load_next(&[]).await.unwrap() {}
    assert_eq!(setup.requests_to("/rest/api/3/issue/1").await, asked);

    setup.change(|jira| {
        jira.issues.push(FakeIssue {
            id: 2,
            ..jira.issues[0].clone()
        });
        jira.issues[1].changed = true;
    });
    sync(&mut syncer).await;
    let content = setup.details("2").content.unwrap();
    let form = content.form.unwrap();
    assert!(form.is_general);
    assert_eq!(form.fields.len(), 2);
    let options = setup.store().field_options("2", "customfield_8").unwrap();
    assert_eq!(options.unwrap()[0].choice.name, "Option 1");
}

#[tokio::test]
async fn issues_that_nobody_can_change_do_not_hide_the_fields_of_others() {
    let setup = with_reviewers().await;
    setup.change(|jira| {
        let issue = |id| FakeIssue {
            id,
            ..jira.issues[0].clone()
        };
        jira.issues = (1..=5).map(issue).collect();
        jira.locked = vec![1, 2, 3, 4, 5];
    });
    let mut syncer = setup.syncer();
    sync(&mut syncer).await;
    let asked = async || {
        let mut asked = 0;
        for id in 1..=5 {
            asked += setup.requests_to(&format!("/rest/api/3/issue/{id}")).await;
        }
        asked
    };
    assert_eq!(asked().await, 0);
    for _ in 0..2 {
        syncer.begin_round();
        while syncer.load_next(&[]).await.unwrap() {}
        assert_eq!(asked().await, 3);
    }

    // One of the first two that a new start of Fettle asks for.
    let mut syncer = setup.syncer();
    syncer.sync().await.unwrap();
    setup.change(|jira| jira.locked = vec![1, 3, 4, 5]);
    syncer.begin_round();
    while syncer.load_next(&[]).await.unwrap() {}
    assert!(setup.details("1").content.unwrap().form.is_some());
}

async fn with_reporter(needs_reporter: Option<bool>) -> Setup {
    let setup = Setup::new(FakeJira {
        issues: vec![FakeIssue {
            fields: json!({
                "issuetype": { "id": "1", "name": "Task", "subtask": false },
                "project": { "id": "10", "key": "DEMO", "name": "Demo" },
                "reporter": { "accountId": SAM, "displayName": "Sam Potter" },
            }),
            ..mine(1)
        }],
        needs_reporter,
        ..Default::default()
    })
    .await;
    let mut syncer = setup.syncer();
    sync(&mut syncer).await;
    let loaded = syncer.login().unwrap().issue("1").await.unwrap();
    loaded.save(&mut setup.store()).unwrap();
    setup
}

fn reporter(person: Option<Person>) -> Edit {
    Edit::Field(FieldEdit {
        field: Field {
            id: "reporter".into(),
            name: "Reporter".into(),
            kind: FieldType::Person,
        },
        value: person.map(|person| FieldValue::People(vec![person])),
    })
}

fn shown_reporter(setup: &Setup) -> Option<String> {
    let person = setup.details("1").issue.fields.reporter?;
    Some(person.id)
}

#[tokio::test]
async fn jira_says_whether_the_reporter_can_be_changed() {
    for needs_reporter in [None, Some(false), Some(true)] {
        let setup = with_reporter(needs_reporter).await;
        let form = setup.details("1").content.unwrap().form.unwrap();
        let mut fields = form.fields.into_iter();
        let found = fields.find(|form| form.field.id == "reporter");
        assert_eq!(found.map(|form| form.is_required), needs_reporter);
    }
}

#[tokio::test]
async fn a_new_reporter_shows_at_once_and_can_be_taken_back_before_it_is_sent() {
    let setup = with_reporter(Some(false)).await;

    setup.store().change("1", reporter(Some(me()))).unwrap();
    assert_eq!(shown_reporter(&setup).as_deref(), Some(ME));
    // It has its own place in the issue, so it must not appear a second time.
    assert_eq!(filled(&setup), Some(Vec::new()));
    assert_eq!(setup.store().changes().unwrap().waiting, 1);

    // Fettle still knows who it was, even if nobody can assign issues to them.
    let known = setup.store().field_options("1", "reporter").unwrap();
    assert_eq!(known.unwrap()[0].choice, Choice::from(sam()));
    setup.store().change("1", reporter(Some(sam()))).unwrap();
    assert_eq!(shown_reporter(&setup).as_deref(), Some(SAM));
    assert_eq!(setup.store().changes().unwrap(), Changes::default());
}

#[tokio::test]
async fn a_new_reporter_reaches_jira_but_never_silently_replaces_the_one_of_someone_else() {
    let setup = with_reporter(Some(false)).await;
    let mut syncer = setup.syncer();
    syncer.sync().await.unwrap();

    setup.store().change("1", reporter(Some(me()))).unwrap();
    syncer.sync().await.unwrap();
    assert_eq!(in_jira(&setup, "reporter")["accountId"], ME);
    assert_eq!(shown_reporter(&setup).as_deref(), Some(ME));

    setup.store().change("1", reporter(None)).unwrap();
    assert_eq!(shown_reporter(&setup), None);
    setup.change(|jira| {
        jira.issues[0].fields["reporter"] =
            json!({ "accountId": SAM, "displayName": "Sam Potter" });
    });
    syncer.sync().await.unwrap();
    let changes = setup.store().changes().unwrap();
    let rejection = &changes.rejected[0].rejection;
    assert!(rejection.is_conflict);
    assert_eq!(
        rejection.reason,
        "Someone else changed Reporter to Sam Potter."
    );

    setup.store().retry_change(changes.rejected[0].id).unwrap();
    syncer.sync().await.unwrap();
    assert_eq!(in_jira(&setup, "reporter"), Value::Null);
    assert_eq!(shown_reporter(&setup), None);
}

async fn with_tabs() -> Setup {
    let setup = with_reviewers().await;
    setup.change(|jira| {
        jira.tabs = vec![
            ("Field Tab", &["description"]),
            ("QA", &["customfield_8", "customfield_7"]),
        ];
        jira.issues.push(FakeIssue {
            id: 2,
            ..jira.issues[0].clone()
        });
    });
    sync(&mut setup.syncer()).await;
    setup
}

/// Like opening the issue.
async fn load_tabs(setup: &Setup, login: &Login, id: &str) -> Result<Changed, JiraError> {
    let issue = setup.details(id).issue;
    let Some(tabs) = login.tabs(&issue).await? else {
        return Ok(Changed::default());
    };
    let changed = setup.store().save_tabs(login.account(), &issue, &tabs);
    Ok(changed.unwrap())
}

fn names(tabs: Option<Vec<FieldTab>>) -> Option<Vec<String>> {
    tabs.map(|tabs| tabs.into_iter().map(|tab| tab.name).collect())
}

#[tokio::test]
async fn one_issue_tells_the_tabs_of_all_others_like_it() {
    let setup = with_tabs().await;
    let mut syncer = setup.syncer();
    sync(&mut syncer).await;
    let login = syncer.login().unwrap();
    assert_eq!(setup.details("1").tabs, None);

    let changed = load_tabs(&setup, &login, "1").await.unwrap();
    assert!(changed.issues.contains("1"));
    let tabs = [
        ("Field Tab", vec!["description"]),
        ("QA", vec!["customfield_7", "customfield_8"]),
    ];
    let tabs = tabs.map(|(name, fields)| FieldTab {
        name: name.into(),
        fields: fields.into_iter().map(String::from).collect(),
    });
    assert_eq!(setup.details("1").tabs, Some(tabs.to_vec()));
    assert_eq!(setup.details("2").tabs, Some(tabs.to_vec()));

    // Once is enough until the next login or start.
    setup.change(|jira| jira.tabs.truncate(1));
    load_tabs(&setup, &login, "2").await.unwrap();
    assert_eq!(setup.requests_to(TABS).await, 1);

    let mut syncer = setup.syncer();
    sync(&mut syncer).await;
    let changed = load_tabs(&setup, &syncer.login().unwrap(), "2").await;
    assert!(changed.unwrap().issues.contains("2"));
    assert_eq!(names(setup.details("1").tabs).unwrap(), ["Field Tab"]);
}

#[tokio::test]
async fn asks_again_for_tabs_that_jira_did_not_tell() {
    let setup = with_tabs().await;
    let mut syncer = setup.syncer();
    sync(&mut syncer).await;
    let login = syncer.login().unwrap();

    // Another issue of the same type may tell them.
    setup.change(|jira| jira.refuses_edits = true);
    let changed = load_tabs(&setup, &login, "1").await.unwrap();
    assert_eq!(changed, Changed::default());
    setup.change(|jira| {
        jira.refuses_edits = false;
        jira.failing = Some((TABS, 500));
    });
    load_tabs(&setup, &login, "1").await.unwrap_err();
    assert_eq!(setup.details("1").tabs, None);

    setup.change(|jira| jira.failing = None);
    load_tabs(&setup, &login, "2").await.unwrap();
    assert_eq!(names(setup.details("1").tabs).unwrap(), ["Field Tab", "QA"]);
}
