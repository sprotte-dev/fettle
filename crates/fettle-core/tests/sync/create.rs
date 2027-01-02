//! New issues on their way to a simulated Jira.

use fettle_core::{
    create::{Attempt, CreateField, Creation, NewIssue},
    fields::{Choice, Field, FieldType, FieldValue, FilledField},
    issue::{Kind, Priority, Project},
    list::ListId,
    store::StoreError,
    sync::{Syncer, create::Answer, lookup::Login},
};
use serde_json::json;

use crate::{
    fake_jira::{FakeJira, PROJECT, Setup, me, mine, release, sam},
    lists::{self, project as project_list},
};

const TEXT: &str = "Kettle leaks";

/// A login that has worked, with the project of all issues chosen.
async fn connected(jira: FakeJira) -> (Setup, Syncer, Login) {
    let (setup, mut syncer) = lists::chosen(jira).await;
    round(&mut syncer, None).await;
    let login = syncer.login().unwrap();
    (setup, syncer, login)
}

async fn round(syncer: &mut Syncer, visible: Option<&ListId>) {
    crate::sync(syncer).await;
    lists::load_all(syncer, visible).await;
}

fn new_issue() -> NewIssue {
    NewIssue {
        project: Project {
            id: PROJECT.to_string(),
            key: "DEMO".into(),
            name: "Demo".into(),
        },
        kind: Kind {
            id: "1".into(),
            name: "Bug".into(),
            is_subtask: false,
        },
        summary: TEXT.into(),
        description: None,
        assignee: Some(me()),
        priority: None,
        labels: Vec::new(),
        parent: None,
        fields: Vec::new(),
        emptied: Vec::new(),
        needs_reporter: false,
    }
}

fn begin(setup: &Setup, login: &Login, new: &NewIssue) -> Attempt {
    setup
        .store()
        .begin_creation(login.account(), &new.project.id)
        .unwrap()
}

async fn create(setup: &Setup, login: &Login, new: &NewIssue) -> Creation {
    let answer = login.create(new, &begin(setup, login, new)).await.unwrap();
    save(setup, answer)
}

fn save(setup: &Setup, answer: Answer) -> Creation {
    answer.save(&mut setup.store()).unwrap();
    answer.into_creation()
}

fn attempt(setup: &Setup) -> Option<Attempt> {
    let store = setup.store();
    let account = store.sync_state().unwrap().unwrap().account;
    store.unfinished_issue(&account).unwrap().attempt
}

fn ids(setup: &Setup, list: &ListId) -> Vec<String> {
    let mut issues = setup.store().list(list).unwrap().issues;
    issues.sort_by(|a, b| a.id.cmp(&b.id));
    issues.into_iter().map(|issue| issue.id).collect()
}

fn created(id: &str) -> Creation {
    Creation::Created {
        key: format!("DEMO-{id}"),
        id: Some(id.into()),
    }
}

#[tokio::test]
async fn finds_out_what_jira_asks_for() {
    let (_setup, _, login) = connected(FakeJira::default()).await;

    let types = login.create_types("10").await.unwrap();
    let types: Vec<_> = types
        .iter()
        .map(|found| (&*found.kind.name, found.kind.is_subtask, found.level))
        .collect();
    assert_eq!(
        types,
        [("Bug", false, Some(0)), ("Sub-task", true, Some(-1))]
    );

    let form = login.create_form("10", "1").await.unwrap();
    use CreateField::{Description, Labels, Priority as PriorityField, Summary};
    assert_eq!(form.fields, [Summary, Labels, Description, PriorityField]);
    assert_eq!(form.required, [Summary, Description]);
    assert_eq!(form.unsupported, ["Name of customfield_2"]);
    let others: Vec<_> = form
        .others
        .iter()
        .map(|other| (&*other.field.id, other.field.kind, other.is_required))
        .collect();
    assert_eq!(
        others,
        [
            ("customfield_3", FieldType::Choice, true),
            ("customfield_4", FieldType::People, false),
            ("customfield_5", FieldType::Choice, true),
            // Jira fills it in, but not with anything that Fettle can show.
            ("customfield_6", FieldType::Choice, false),
            ("duedate", FieldType::Date, false),
        ]
    );
    let default = |id: &str, name: &str| {
        let (id, name) = (id.into(), name.into());
        FieldValue::Choices(vec![Choice { id, name }])
    };
    assert_eq!(
        form.defaults,
        [
            ("customfield_5".into(), default("1", "Option 1")),
            ("priority".into(), default("2", "High")),
        ]
        .into()
    );
    assert_eq!(form.options["customfield_3"][0].choice.name, "Option 1");
    assert_eq!(form.priorities[0].name, "High");
    assert!(form.needs_reporter);
}

#[tokio::test]
async fn knows_whether_customers_can_see_a_new_issue() {
    for (project_type, expected) in [
        (None, None),
        (Some("software"), Some(false)),
        (Some("service_desk"), Some(true)),
    ] {
        let jira = FakeJira {
            project_type,
            ..FakeJira::default()
        };
        let (_setup, _, login) = connected(jira).await;
        let form = login.create_form("10", "1").await.unwrap();
        assert_eq!(form.has_customers, expected);
    }
}

#[tokio::test]
async fn sends_other_fields_in_the_format_of_their_type() {
    let (setup, _, login) = connected(FakeJira::default()).await;
    let filled = |id: &str, kind, value| FilledField {
        field: Field {
            id: id.into(),
            name: id.into(),
            kind,
        },
        value,
    };
    let severity = Choice {
        id: "1".into(),
        name: "Option 1".into(),
    };
    let new = NewIssue {
        fields: vec![
            filled(
                "customfield_3",
                FieldType::Choice,
                FieldValue::Choices(vec![severity]),
            ),
            filled(
                "customfield_4",
                FieldType::People,
                FieldValue::People(vec![me(), sam()]),
            ),
            filled(
                "duedate",
                FieldType::Date,
                FieldValue::Date("2027-01-31".parse().unwrap()),
            ),
        ],
        emptied: vec![Field {
            id: "customfield_5".into(),
            name: "Name of customfield_5".into(),
            kind: FieldType::Choice,
        }],
        ..new_issue()
    };
    assert!(matches!(
        create(&setup, &login, &new).await,
        Creation::Created { .. }
    ));

    let mut sent = json!(null);
    setup.change(|jira| sent = jira.created[0]["fields"].clone());
    assert_eq!(sent["customfield_3"], json!({ "id": "1" }));
    assert_eq!(
        sent["customfield_4"],
        json!([{ "accountId": me().id }, { "accountId": sam().id }])
    );
    assert_eq!(sent["duedate"], "2027-01-31");
    // Jira would replace `null` with the default value.
    assert_eq!(sent["customfield_5"], json!({ "id": "-1" }));
}

#[tokio::test]
async fn remembers_types_and_forms_until_the_account_changes() {
    let (setup, _, login) = connected(FakeJira::default()).await;
    let mut store = setup.store();
    assert_eq!(store.create_types("10").unwrap(), None);
    let types = login.create_types("10").await.unwrap();
    let form = login.create_form("10", "1").await.unwrap();

    store
        .save_create_types(login.account(), "10", &types)
        .unwrap();
    store
        .save_create_form(login.account(), "10", "1", &form)
        .unwrap();

    assert_eq!(setup.store().create_types("10").unwrap(), Some(types));
    assert_eq!(
        setup.store().create_form("10", "1").unwrap().as_ref(),
        Some(&form)
    );
    assert_eq!(setup.store().create_form("10", "2").unwrap(), None);
    let severity = |kind| {
        let store = setup.store();
        store.options_for_new("10", kind, "customfield_3").unwrap()
    };
    assert_eq!(severity("1").unwrap()[0].choice.name, "Option 1");
    assert_eq!(severity("2"), None);
    let found = &form.options["customfield_3"];
    store
        .save_field_options(login.account(), "10", "customfield_3", found)
        .unwrap();
    assert_eq!(severity("2").as_ref(), Some(found));

    // An older version did not know most fields.
    let older = "UPDATE choices SET choices = json_remove(choices, '$.others', '$.options')
                 WHERE what LIKE '%form%'";
    assert_eq!(setup.connection().execute(older, []).unwrap(), 1);
    assert_eq!(store.create_form("10", "1").unwrap(), None);

    setup.change(|jira| jira.user = Some("sam"));
    crate::sync(&mut setup.syncer()).await;
    assert_eq!(store.create_types("10").unwrap(), None);
    assert_eq!(store.create_form("10", "1").unwrap(), None);
    let late = store.save_create_types(login.account(), "10", &[]);
    assert!(matches!(late, Err(StoreError::OtherAccount)));
}

#[tokio::test]
async fn a_new_issue_is_saved_at_once_and_stays_in_its_lists() {
    let (setup, mut syncer, login) = connected(FakeJira {
        issues: vec![mine(1)],
        ..Default::default()
    })
    .await;
    let draft = json!({ "summary": TEXT });
    setup
        .store()
        .save_new_issue(login.account(), Some(&draft))
        .unwrap();
    assert_eq!(
        setup
            .store()
            .unfinished_issue(login.account())
            .unwrap()
            .draft,
        Some(draft)
    );

    let body = json!({ "type": "doc", "version": 1, "content": [] });
    let new = NewIssue {
        description: Some(body.clone()),
        priority: Some(Priority {
            id: "2".into(),
            name: "High".into(),
        }),
        labels: vec!["tea".into()],
        needs_reporter: true,
        ..new_issue()
    };
    assert_eq!(create(&setup, &login, &new).await, created("2"));

    let saved = setup.details("2");
    assert_eq!(saved.issue.summary, TEXT);
    assert!(saved.issue.is_mine);
    assert_eq!(saved.description, Some(body.clone()));
    for list in [ListId::Mine, project_list()] {
        assert_eq!(ids(&setup, &list), ["1", "2"]);
    }
    assert_eq!(ids(&setup, &ListId::Recent), ["2"]);
    let unfinished = setup.store().unfinished_issue(login.account()).unwrap();
    assert_eq!((unfinished.draft, unfinished.attempt), (None, None));
    {
        let jira = setup.jira();
        assert_eq!(
            jira.created[0]["fields"],
            json!({
                "project": { "id": "10" },
                "issuetype": { "id": "1" },
                "summary": TEXT,
                "description": body,
                "assignee": { "id": "me" },
                "priority": { "id": "2" },
                "labels": ["tea"],
                "reporter": { "id": "me" },
            })
        );
    }

    // The search does not know the new issue yet, except when it is asked for by its ID.
    setup.change(|jira| jira.outdated = Some(vec![mine(1)]));
    round(&mut syncer, Some(&project_list())).await;
    for list in [ListId::Mine, project_list()] {
        assert_eq!(ids(&setup, &list), ["1", "2"]);
    }
}

#[tokio::test]
async fn a_new_issue_appears_in_its_release_at_once() {
    let (setup, mut syncer, login) = connected(FakeJira {
        releases: vec![release(1, "Winter"), release(2, "Spring")],
        custom_fields: vec![("fixVersions", "Fix versions", "multiversion")],
        ..Default::default()
    })
    .await;
    let list = |id: &str| ListId::Release(id.into());
    for id in ["1", "2"] {
        lists::load_all(&mut syncer, Some(&list(id))).await;
    }
    let winter = Choice {
        id: "1".into(),
        name: "Winter".into(),
    };
    let new = NewIssue {
        fields: vec![FilledField {
            field: Field {
                id: "fixVersions".into(),
                name: "Fix versions".into(),
                kind: FieldType::Versions,
            },
            value: FieldValue::Choices(vec![winter]),
        }],
        ..new_issue()
    };

    create(&setup, &login, &new).await;

    assert_eq!(ids(&setup, &list("1")), ["1"]);
    assert!(ids(&setup, &list("2")).is_empty());

    // The search does not know the new issue yet.
    setup.change(|jira| jira.outdated = Some(Vec::new()));
    round(&mut syncer, Some(&list("1"))).await;
    assert_eq!(ids(&setup, &list("1")), ["1"]);
}

#[tokio::test]
async fn an_issue_for_someone_else_is_not_mine() {
    let (setup, _, login) = connected(FakeJira::default()).await;
    let new = NewIssue {
        assignee: Some(sam()),
        ..new_issue()
    };

    create(&setup, &login, &new).await;

    assert!(ids(&setup, &ListId::Mine).is_empty());
    assert_eq!(ids(&setup, &project_list()), ["1"]);
}

#[tokio::test]
async fn an_issue_of_another_project_gets_no_list_of_its_own() {
    let (setup, _, login) = connected(FakeJira::default()).await;
    let lists = setup.store().list_states().unwrap().len();
    let mut new = new_issue();
    new.project.id = "11".into();

    create(&setup, &login, &new).await;

    assert_eq!(ids(&setup, &ListId::Mine), ["1"]);
    assert!(ids(&setup, &project_list()).is_empty());
    assert_eq!(setup.store().list_states().unwrap().len(), lists);
}

#[tokio::test]
async fn a_refused_issue_can_be_sent_again() {
    let (setup, _, login) = connected(FakeJira {
        refusal: Some("Too short."),
        ..Default::default()
    })
    .await;

    let refused = create(&setup, &login, &new_issue()).await;
    assert_eq!(
        refused,
        Creation::Refused {
            reason: "Not today.".into(),
            fields: [("summary".into(), "Too short.".into())].into(),
        }
    );
    assert_eq!(attempt(&setup), None);

    setup.change(|jira| jira.refusal = None);
    assert_eq!(create(&setup, &login, &new_issue()).await, created("1"));
}

#[tokio::test]
async fn a_failed_draft_write_leaves_no_attempt() {
    let (setup, _, login) = connected(FakeJira::default()).await;
    setup
        .connection()
        .execute_batch(
            "CREATE TRIGGER fail_draft BEFORE INSERT ON settings WHEN NEW.name = 'newIssue'
             BEGIN SELECT RAISE(ABORT, 'disk full'); END;",
        )
        .unwrap();
    let draft = json!({ "summary": TEXT });
    let result = setup
        .store()
        .begin_creation_with_draft(login.account(), "10", Some(&draft));
    assert!(result.is_err());
    assert_eq!(attempt(&setup), None);
}

#[tokio::test]
async fn after_a_lost_response_nothing_is_sent_until_the_user_decides() {
    let (setup, _, login) = connected(FakeJira {
        issues: vec![mine(1)],
        loses_responses: true,
        ..Default::default()
    })
    .await;

    let old = json!({ "summary": "Old" });
    let sent = json!({ "summary": TEXT });
    let mut store = setup.store();
    store.save_new_issue(login.account(), Some(&old)).unwrap();
    let started = store
        .begin_creation_with_draft(login.account(), "10", Some(&sent))
        .unwrap();
    let creation = save(&setup, login.create(&new_issue(), &started).await.unwrap());
    assert!(matches!(creation, Creation::Unknown { .. }), "{creation:?}");

    // Every call opens the database again, like a restart.
    let again = setup
        .store()
        .begin_creation_with_draft(login.account(), "10", Some(&old));
    assert!(matches!(again, Err(StoreError::AlreadyCreating)));
    assert_eq!(
        setup
            .store()
            .unfinished_issue(login.account())
            .unwrap()
            .draft,
        Some(sent)
    );

    // The search needs a moment to know the issue.
    let attempt = attempt(&setup).unwrap();
    setup.change(|jira| jira.outdated = Some(Vec::new()));
    assert!(login.find_created(&attempt).await.unwrap().is_none());

    setup.change(|jira| jira.outdated = None);
    let found = login.find_created(&attempt).await.unwrap().unwrap();
    assert_eq!(save(&setup, found), created("2"));
    assert_eq!(ids(&setup, &ListId::Mine), ["1", "2"]);
    assert_eq!(setup.jira().created.len(), 1);
    begin(&setup, &login, &new_issue());
}

#[tokio::test]
async fn a_lost_response_finds_the_mark_only_in_the_saved_project() {
    let (setup, _, login) = connected(FakeJira {
        loses_responses: true,
        ..Default::default()
    })
    .await;
    let mut new = new_issue();
    new.project.id = "11".into();
    let creation = create(&setup, &login, &new).await;
    assert!(matches!(creation, Creation::Unknown { .. }));

    let saved = attempt(&setup).unwrap();
    assert_eq!(saved.project_id, "11");
    let other = Attempt {
        project_id: PROJECT.to_string(),
        ..saved.clone()
    };
    assert!(login.find_created(&other).await.unwrap().is_none());
    let found = login.find_created(&saved).await.unwrap().unwrap();
    assert_eq!(save(&setup, found), created("1"));
    assert_eq!(attempt(&setup), None);
    assert_eq!(setup.jira().created.len(), 1);
}

#[tokio::test]
async fn recovering_an_open_issue_reports_only_new_list_memberships() {
    let (setup, _, login) = connected(FakeJira {
        loses_responses: true,
        ..Default::default()
    })
    .await;
    create(&setup, &login, &new_issue()).await;
    let attempt = attempt(&setup).unwrap();
    let loaded = login.issue("1").await.unwrap();
    loaded.save(&mut setup.store()).unwrap();
    assert!(ids(&setup, &ListId::Recent).is_empty());
    let (id, opened) = loaded.save_as_opened(&mut setup.store()).unwrap();
    assert_eq!(id, "1");
    assert_eq!(opened.lists, [ListId::Recent].into());

    let found = login.find_created(&attempt).await.unwrap().unwrap();
    let changed = found.save(&mut setup.store()).unwrap();
    assert!(changed.issues.is_empty());
    assert_eq!(changed.lists, [ListId::Mine, project_list()].into());
    assert!(found.save(&mut setup.store()).unwrap().is_empty());
}

#[tokio::test]
async fn creating_again_first_looks_for_an_issue_that_arrived_late() {
    let (setup, _, login) = connected(FakeJira {
        loses_responses: true,
        ..Default::default()
    })
    .await;
    create(&setup, &login, &new_issue()).await;
    let attempt = attempt(&setup).unwrap();

    let found = login.create_again(&new_issue(), &attempt).await.unwrap();

    assert_eq!(save(&setup, found), created("1"));
    assert_eq!(setup.jira().created.len(), 1);
}

#[tokio::test]
async fn creating_again_keeps_the_first_attempt_until_the_issue_is_there() {
    let (setup, _, login) = connected(FakeJira {
        loses_responses: true,
        ..Default::default()
    })
    .await;
    create(&setup, &login, &new_issue()).await;
    let first = attempt(&setup).unwrap();

    setup.change(|jira| {
        jira.outdated = Some(Vec::new());
        jira.refusal = Some("Too short.");
    });
    let refused = login.create_again(&new_issue(), &first).await.unwrap();
    let reason = "Not today. Too short.".into();
    assert_eq!(save(&setup, refused), Creation::Unknown { reason });
    assert_eq!(attempt(&setup).as_ref(), Some(&first));

    setup.change(|jira| jira.failing = Some(("myself", 503)));
    assert!(login.create_again(&new_issue(), &first).await.is_err());

    setup.change(|jira| {
        jira.failing = None;
        jira.refusal = None;
        jira.loses_responses = false;
    });
    let answer = login.create_again(&new_issue(), &first).await.unwrap();
    assert_eq!(save(&setup, answer), created("2"));
    assert_eq!(attempt(&setup), None);
}

#[tokio::test]
async fn an_unfinished_issue_stays_with_its_account() {
    let (setup, _, login) = connected(FakeJira::default()).await;
    let store = setup.store();
    let draft = json!({ "summary": TEXT });
    store.save_new_issue(login.account(), Some(&draft)).unwrap();

    setup.change(|jira| jira.user = Some("sam"));
    crate::sync(&mut setup.syncer()).await;
    // The window may still show the first account.
    let latest = json!({ "summary": "Kettle leaks a lot" });
    store
        .save_new_issue(login.account(), Some(&latest))
        .unwrap();

    let other = store.sync_state().unwrap().unwrap().account;
    assert_ne!(other, login.account());
    assert_eq!(store.unfinished_issue(&other).unwrap().draft, None);
    setup.change(|jira| jira.user = None);
    crate::sync(&mut setup.syncer()).await;
    assert_eq!(
        store.unfinished_issue(login.account()).unwrap().draft,
        Some(latest)
    );
}

#[tokio::test]
async fn sends_nothing_without_a_connection() {
    let (setup, _, login) = connected(FakeJira::default()).await;
    setup.change(|jira| jira.failing = Some(("myself", 503)));

    let new = new_issue();
    let result = login.create(&new, &begin(&setup, &login, &new)).await;

    assert!(result.is_err());
    assert!(setup.jira().created.is_empty());
}

#[tokio::test]
async fn an_issue_that_cannot_be_loaded_still_counts_as_created() {
    let (setup, _, login) = connected(FakeJira {
        breaks_after_change: true,
        ..Default::default()
    })
    .await;

    let creation = create(&setup, &login, &new_issue()).await;

    let key = "DEMO-1".into();
    assert_eq!(creation, Creation::Created { key, id: None });
    assert_eq!(attempt(&setup), None);
}

#[tokio::test]
async fn an_issue_that_still_gets_pictures_is_lost_until_it_can_be_loaded() {
    let (setup, _, login) = connected(FakeJira {
        breaks_after_change: true,
        ..Default::default()
    })
    .await;
    let new = new_issue();
    let begun = begin(&setup, &login, &new);

    let answer = login.create(&new, &begun).await.unwrap().expect_issue();
    let Creation::Unknown { reason } = save(&setup, answer) else {
        panic!("expected a lost issue");
    };
    assert!(reason.contains("DEMO-1"), "{reason}");
    let open = attempt(&setup).unwrap();
    assert_eq!(open.mark, begun.mark);
    assert!(login.create_again(&new, &open).await.is_err());

    // Jira has confirmed the issue, so it is not sent again while the search does not know it.
    setup.change(|jira| {
        jira.breaks_after_change = false;
        jira.breaks_at = None;
        jira.outdated = Some(Vec::new());
    });
    let found = login.create_again(&new, &open).await.unwrap();
    assert_eq!(save(&setup, found.expect_issue()), created("1"));
    assert_eq!(setup.jira().created.len(), 1);
    assert_eq!(attempt(&setup), None);
}

#[tokio::test]
async fn offers_parents_of_the_project_with_those_that_fit_first() {
    let of_type = |id: u64, kind: &str, is_subtask: bool| {
        let mut issue = mine(id);
        issue.fields = json!({
            "issuetype": { "id": kind, "name": kind, "subtask": is_subtask },
            "project": { "id": "10", "key": "DEMO", "name": "Demo" },
        });
        issue.version = id as u32;
        issue
    };
    let (setup, ..) = connected(FakeJira {
        issues: vec![
            of_type(1, "epic", false),
            of_type(2, "bug", false),
            of_type(3, "subtask", true),
        ],
        ..Default::default()
    })
    .await;
    let parents = |project: &str, preferred: &str| -> Vec<String> {
        let store = setup.store();
        let found = store.parents_in_project(project, &[preferred.into()], "");
        found.unwrap().into_iter().map(|issue| issue.id).collect()
    };

    assert_eq!(parents("10", "epic"), ["1", "2"]);
    assert_eq!(parents("10", "bug"), ["2", "1"]);
    assert!(parents("11", "bug").is_empty());
}
