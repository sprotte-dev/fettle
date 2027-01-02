//! The same change to several issues at once.

use std::sync::{Arc, Mutex};

use fettle_core::{
    change::{Edit, EntriesEdit, IssueEdit},
    fields::{Choice, Field, FieldType, FieldValue},
    jira::JiraError,
    store::StoreError,
    sync::{SyncError, Syncer},
};
use serde_json::{Value, json};

use crate::{
    fake_jira::{FakeIssue, FakeJira, SAM, Setup, mine, sam},
    lists::{chosen, load_all},
    sync,
};

const COMPONENTS: &str = "customfield_9";

fn issue(id: u64, kind: &str, components: &[&str]) -> FakeIssue {
    let components = components.iter().map(|id| json!({ "id": id, "name": id }));
    FakeIssue {
        fields: json!({
            "issuetype": { "id": kind, "name": kind, "subtask": false },
            "project": { "id": "10", "key": "DEMO", "name": "Demo" },
            COMPONENTS: components.collect::<Value>(),
        }),
        ..mine(id)
    }
}

async fn with(issues: Vec<FakeIssue>) -> (Setup, Syncer) {
    let setup = Setup::new(FakeJira {
        issues,
        custom_fields: vec![(COMPONENTS, "Parts", "multiselect")],
        ..Default::default()
    })
    .await;
    let mut syncer = setup.syncer();
    sync(&mut syncer).await;
    (setup, syncer)
}

fn add(id: &str) -> Edit {
    Edit::Entries(EntriesEdit {
        field: Field {
            id: COMPONENTS.into(),
            name: "Parts".into(),
            kind: FieldType::Choices,
        },
        added: vec![Choice {
            id: id.into(),
            name: id.into(),
        }],
        removed: Vec::new(),
    })
}

fn change(setup: &Setup, ids: &[String], edit: &Edit) -> Result<(), StoreError> {
    let mut store = setup.store();
    let account = store.sync_state().unwrap().unwrap().account;
    let edits = ids.iter().map(|id| IssueEdit {
        id: id.clone(),
        edit: edit.clone(),
        before: None,
    });
    store.change_issues_for(&account, edits.collect())
}

fn texts(ids: &[u64]) -> Vec<String> {
    ids.iter().map(ToString::to_string).collect()
}

fn waiting(setup: &Setup) -> usize {
    let changes = setup.store().changes().unwrap();
    assert!(changes.rejected.is_empty());
    changes.waiting
}

fn in_order(mut ids: Vec<String>) -> Vec<String> {
    ids.sort();
    ids
}

#[tokio::test]
async fn either_all_issues_change_or_none() {
    let (setup, _) = with(vec![mine(1), mine(2)]).await;
    let edit = Edit::Assignee(Some(sam()));

    let error = change(&setup, &texts(&[1, 2, 3]), &edit).unwrap_err();
    assert!(matches!(error, StoreError::UnknownIssue));
    assert_eq!(waiting(&setup), 0);
    assert!(setup.saved().iter().all(|issue| issue.is_mine));

    change(&setup, &texts(&[1, 2]), &edit).unwrap();
    assert_eq!(waiting(&setup), 2);
    assert!(setup.saved().iter().all(|issue| !issue.is_mine));
}

/// Jira stops working in the middle of 30 changes and then works again.
async fn interrupted_by(status: u16) -> SyncError {
    let all: Vec<u64> = (1..=30).collect();
    let (setup, mut syncer) = with(all.iter().copied().map(mine).collect()).await;
    change(&setup, &texts(&all), &Edit::Assignee(Some(sam()))).unwrap();
    setup.change(|jira| jira.stops_after = Some((12, status)));
    let error = syncer.sync().await.unwrap_err();

    // Nothing is lost, rejected or shown as it was before.
    assert_eq!(waiting(&setup), 18);
    assert!(setup.saved().iter().all(|issue| !issue.is_mine));

    setup.change(|jira| jira.stops_after = None);
    syncer.sync().await.unwrap();
    assert_eq!(waiting(&setup), 0);
    for issue in &setup.jira().issues {
        assert_eq!(issue.assignee.as_deref(), Some(SAM));
        assert_eq!(issue.version, 1, "every change is sent once");
    }
    error
}

#[tokio::test]
async fn many_changes_go_on_after_a_rate_limit() {
    let error = interrupted_by(429).await;
    assert!(matches!(
        error,
        SyncError::Jira(JiraError::RateLimited { .. })
    ));
}

#[tokio::test]
async fn many_changes_go_on_after_an_outage() {
    let error = interrupted_by(503).await;
    assert!(matches!(
        error,
        SyncError::Jira(JiraError::RequestFailed { status: 503, .. })
    ));
}

#[tokio::test]
async fn the_window_hears_about_changes_before_the_last_one_is_sent() {
    let (setup, mut syncer) = with((1..=3).map(mine).collect()).await;
    change(&setup, &texts(&[1, 2, 3]), &Edit::Assignee(Some(sam()))).unwrap();
    let heard = Arc::new(Mutex::new(Vec::new()));
    let hearing = heard.clone();
    let account = syncer.saved_account().unwrap().to_owned();
    syncer.on_progress(move |about, changed| {
        assert_eq!(about, account);
        hearing.lock().unwrap().push(changed.issues);
    });

    syncer.sync().await.unwrap();
    let last = syncer.take_changed().issues;
    let heard = heard.lock().unwrap();
    assert_eq!(heard.len(), 2);
    assert!(heard[0].contains("1") && heard[1].contains("2") && last.contains("3"));
}

#[tokio::test]
async fn issues_of_the_same_type_share_what_can_be_changed() {
    let issues = vec![
        issue(1, "task", &[]),
        issue(2, "task", &[]),
        issue(3, "bug", &[]),
        issue(4, "task", &[]),
    ];
    let (setup, syncer) = with(issues).await;
    setup.change(|jira| jira.locked = vec![4]);
    let login = syncer.login().unwrap();
    for id in ["1", "4"] {
        let loaded = login.issue(id).await.unwrap();
        loaded.save(&mut setup.store()).unwrap();
    }

    let groups = setup.store().forms_of(&texts(&[1, 2, 3, 4, 5])).unwrap();
    let fields_of = |id: &str| {
        let mut groups = groups.iter();
        let group = groups.find(|group| group.issue_ids.iter().any(|other| other == id));
        let group = group.unwrap();
        let fields = group.fields.as_ref().map(|fields| {
            let names = fields.iter().map(|asked| asked.field.name.clone());
            names.collect::<Vec<_>>()
        });
        (in_order(group.issue_ids.clone()), fields)
    };
    let parts = vec!["Parts".to_owned()];
    assert_eq!(fields_of("1"), (texts(&[1, 2]), Some(parts)));
    assert_eq!(fields_of("3"), (texts(&[3]), None));
    assert_eq!(fields_of("4"), (texts(&[4]), Some(Vec::new())));
}

#[tokio::test]
async fn a_field_that_no_list_has_comes_from_one_request_with_unsent_changes() {
    let someone_elses = |id, components: &[&str]| FakeIssue {
        assignee: Some(SAM.into()),
        ..issue(id, "task", components)
    };
    let (setup, mut syncer) = chosen(FakeJira {
        issues: vec![issue(1, "task", &["1"]), someone_elses(2, &["2"])],
        custom_fields: vec![(COMPONENTS, "Parts", "multiselect")],
        ..Default::default()
    })
    .await;
    load_all(&mut syncer, None).await;
    change(&setup, &texts(&[1, 2]), &add("3")).unwrap();

    let parts = |rows: Vec<fettle_core::issue::Issue>, id: &str| {
        let row = rows.into_iter().find(|row| row.id == id).unwrap();
        row.fields.others.get(COMPONENTS).cloned()
    };
    let entries = |ids: &[&str]| {
        let entries = ids.iter().map(|&id| Choice {
            id: id.into(),
            name: id.into(),
        });
        Some(Some(FieldValue::Choices(entries.collect())))
    };
    let ids = texts(&[1, 2]);
    let known = setup.store().issue_rows(&ids, Some(COMPONENTS)).unwrap();
    assert_eq!(parts(known.clone(), "1"), entries(&["1", "3"]));
    assert_eq!(parts(known, "2"), None);

    let login = syncer.login().unwrap();
    let found = login.issue_rows(&ids, COMPONENTS).await.unwrap();
    let found = setup.store().show_found_for(login.account(), found);
    assert_eq!(parts(found.unwrap(), "2"), entries(&["2", "3"]));
    let path = "/rest/api/3/issue/bulkfetch";
    // One for the list and one for both issues.
    assert_eq!(setup.requests_to(path).await, 2);
}

#[tokio::test]
async fn one_issue_tells_what_a_status_asks_for_in_all_others_like_it() {
    let someone_elses = |id, kind| FakeIssue {
        assignee: Some(SAM.into()),
        ..issue(id, kind, &[])
    };
    let (setup, mut syncer) = chosen(FakeJira {
        issues: vec![
            someone_elses(1, "task"),
            someone_elses(2, "task"),
            someone_elses(3, "bug"),
        ],
        custom_fields: vec![(COMPONENTS, "Parts", "multiselect")],
        asks_for_resolution: true,
        ..Default::default()
    })
    .await;
    load_all(&mut syncer, None).await;
    let ids = texts(&[1, 2, 3, 4]);
    // For each issue, the number of resolutions to choose from and whether that is only a guess.
    let done = || {
        let all = setup.store().transitions_of(&ids).unwrap();
        let ways = all.into_iter().map(|changes| {
            let ways = changes.transitions?;
            let done = ways.into_iter().find(|way| way.to.id == "3").unwrap();
            Some((done.resolutions.len(), done.has_unknown_form))
        });
        ways.collect::<Vec<_>>()
    };
    // The sync loads one issue of each type.
    let known = Some((2, false));
    assert_eq!(done(), [known, None, known]);

    let login = syncer.login().unwrap();
    let path = "/rest/api/3/issue/bulkfetch";
    let before = setup.requests_to(path).await;
    let fields = setup.store().fields_to_load().unwrap();
    let loaded = login.transitions(&ids[1..3], &fields).await.unwrap();
    loaded.save(&mut setup.store()).unwrap();
    assert_eq!(setup.requests_to(path).await, before + 1);
    assert_eq!(done(), [known; 3]);
}

#[tokio::test]
async fn a_status_asks_again_for_what_can_have_become_empty() {
    let text = |text: &str| {
        let paragraph = json!({ "type": "text", "text": text });
        let content = json!([{ "type": "paragraph", "content": [paragraph] }]);
        json!({ "type": "doc", "version": 1, "content": content })
    };
    let mut first = FakeIssue {
        assignee: Some(SAM.into()),
        ..issue(1, "task", &["1"])
    };
    first.fields["description"] = text("Old");
    let (setup, mut syncer) = chosen(FakeJira {
        issues: vec![first],
        custom_fields: vec![
            (COMPONENTS, "Parts", "multiselect"),
            ("resolution", "Resolution", "resolution"),
        ],
        asks_for_fields: json!({
            COMPONENTS: {
                "name": "Parts",
                "required": true,
                "operations": ["set"],
                "schema": {
                    "type": "array",
                    "custom": "com.atlassian.jira.plugin.system.customfieldtypes:multiselect",
                },
            },
            "description": {
                "name": "Description",
                "required": true,
                "operations": ["set"],
                "schema": { "type": "string", "system": "description" },
            },
        }),
        ..Default::default()
    })
    .await;
    load_all(&mut syncer, None).await;
    let login = syncer.login().unwrap();
    let loaded = login.issue("1").await.unwrap();
    loaded.save(&mut setup.store()).unwrap();
    let asked = || {
        let changes = setup.store().transitions_of(&texts(&[1])).unwrap();
        let ways = changes[0].transitions.clone().unwrap();
        let done = ways.into_iter().find(|way| way.to.id == "3").unwrap();
        let ids = done.fields.into_iter().map(|asked| asked.field.id);
        ids.collect::<Vec<_>>()
    };
    assert!(asked().is_empty());

    // A list brings in a new version of the issue, but not these fields.
    setup.change(|jira| {
        jira.issues[0].fields[COMPONENTS] = json!([]);
        jira.issues[0].fields["description"] = text("New");
        jira.issues[0].version += 1;
    });
    let lists_show = setup.store().fields_to_load().unwrap();
    let loaded = login.transitions(&texts(&[1]), &lists_show).await.unwrap();
    loaded.save(&mut setup.store()).unwrap();
    let mut missing = asked();
    missing.sort();
    assert_eq!(missing, [COMPONENTS, "description"]);

    // The window finds out which of them are empty.
    let value = async |id: &str| {
        let rows = login.issue_rows(&texts(&[1]), id).await.unwrap();
        rows[0].fields.others[id].clone()
    };
    assert_eq!(value(COMPONENTS).await, None);
    let description = Some(FieldValue::LongText(text("New")));
    assert_eq!(value("description").await, description);

    change(&setup, &texts(&[1]), &add("2")).unwrap();
    assert_eq!(asked(), ["description"]);

    // Nobody can fill it in, but the window has to know whether there is one.
    assert_eq!(value("resolution").await, None);
    setup.jira().issues[0].fields["resolution"] = json!({ "id": "7", "name": "Fixed" });
    let fixed = Choice {
        id: "7".into(),
        name: "Fixed".into(),
    };
    let fixed = Some(FieldValue::Choices(vec![fixed]));
    assert_eq!(value("resolution").await, fixed);
    let loaded = login.issue("1").await.unwrap();
    loaded.save(&mut setup.store()).unwrap();
    let known = setup.store().issue_rows(&texts(&[1]), Some("resolution"));
    assert_eq!(known.unwrap()[0].fields.others["resolution"], fixed);
}

#[tokio::test]
async fn a_selected_issue_stays_saved_outside_of_every_list() {
    let (setup, mut syncer) = with(vec![mine(1), mine(2)]).await;
    let account = setup.store().sync_state().unwrap().unwrap().account;
    let ids = texts(&[1]);
    let mut store = setup.store();
    store.save_selected_issues(&account, &ids).unwrap();
    setup.change(|jira| {
        for issue in &mut jira.issues {
            issue.assignee = None;
        }
    });

    sync(&mut syncer).await;
    assert_eq!(setup.saved_ids(), ["1"]);

    store.save_selected_issues(&account, &[]).unwrap();
    sync(&mut syncer).await;
    assert!(setup.saved_ids().is_empty());
}
