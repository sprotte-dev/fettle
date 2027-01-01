//! Flagging issues as an impediment, with a simulated Jira.

use fettle_core::{
    change::{Changes, Edit, EntriesEdit},
    fields::Choice,
    store::StoreError,
    sync::Syncer,
};
use serde_json::{Value, json};

use crate::{
    fake_jira::{FakeIssue, FakeJira, Setup, mine},
    lists::{chosen, load_all, someone_elses},
    restart_and_sync, sync,
};

const FLAG: &str = "customfield_10";
const IMPEDIMENT: (&str, &str) = ("10019", "Impediment");

fn with_kind(issue: FakeIssue, kind: &str, flag: Value) -> FakeIssue {
    FakeIssue {
        fields: json!({
            "issuetype": { "id": kind, "name": "Task", "subtask": false },
            "project": { "id": "10", "key": "DEMO", "name": "Demo", "projectTypeKey": "software" },
            FLAG: flag,
        }),
        ..issue
    }
}

fn jira() -> FakeJira {
    FakeJira {
        issues: vec![
            with_kind(mine(1), "1", Value::Null),
            with_kind(someone_elses(2), "1", Value::Null),
        ],
        custom_fields: vec![(FLAG, "Markiert", "multicheckboxes")],
        flag: Some(FLAG),
        flag_options: vec![IMPEDIMENT],
        ..Default::default()
    }
}

async fn loaded(jira: FakeJira) -> (Setup, Syncer) {
    let (setup, mut syncer) = chosen(jira).await;
    load_all(&mut syncer, None).await;
    setup.change(|_| {});
    (setup, syncer)
}

fn flag(setup: &Setup, id: &str, is_flagged: bool) {
    let mut store = setup.store();
    let edit = store.flag_edit(id, is_flagged).unwrap();
    store.change(id, edit).unwrap();
}

/// What lists show, by issue: the flag, and whether the user can change it.
fn shown(setup: &Setup) -> Vec<(bool, Option<bool>)> {
    let saved = setup.saved().into_iter();
    saved
        .map(|issue| (issue.is_flagged, issue.impediment))
        .collect()
}

/// The IDs of the chosen options.
fn in_jira(setup: &Setup, index: usize) -> Vec<String> {
    let chosen = setup.jira().issues[index].fields[FLAG].clone();
    let chosen = chosen.as_array().cloned().unwrap_or_default();
    chosen
        .iter()
        .map(|option| option["id"].as_str().unwrap().to_owned())
        .collect()
}

fn changes(setup: &Setup) -> Changes {
    setup.store().changes().unwrap()
}

#[tokio::test]
async fn a_flag_shows_at_once_and_waits_for_a_connection() {
    let (setup, mut syncer) = loaded(jira()).await;
    assert_eq!(shown(&setup), [(false, Some(false)); 2]);
    setup.jira().fails_after_login = true;

    // The second one was never opened.
    flag(&setup, "1", true);
    flag(&setup, "2", true);
    assert!(syncer.sync().await.is_err());
    assert_eq!(shown(&setup), [(true, Some(true)); 2]);
    assert!(setup.details("1").issue.is_flagged);
    assert!(in_jira(&setup, 0).is_empty());
    assert_eq!(changes(&setup).waiting, 2);

    setup.jira().fails_after_login = false;
    restart_and_sync(&setup).await;
    assert_eq!(in_jira(&setup, 0), ["10019"]);
    assert_eq!(in_jira(&setup, 1), ["10019"]);
    assert_eq!(changes(&setup), Changes::default());

    flag(&setup, "2", false);
    assert_eq!(shown(&setup)[1], (false, Some(false)));
    restart_and_sync(&setup).await;
    assert!(in_jira(&setup, 1).is_empty());
    assert_eq!(shown(&setup), [(true, Some(true)), (false, Some(false))]);
    assert_eq!(changes(&setup), Changes::default());
}

#[tokio::test]
async fn other_options_stay() {
    let waiting = json!([{ "id": "10020", "value": "Waiting" }]);
    let (setup, mut syncer) = loaded(FakeJira {
        issues: vec![with_kind(mine(1), "1", waiting)],
        flag_options: vec![("10020", "Waiting"), IMPEDIMENT],
        ..jira()
    })
    .await;
    assert_eq!(shown(&setup), [(true, Some(false))]);

    flag(&setup, "1", true);
    // Meanwhile, someone else chooses another one.
    let others = json!([{ "id": "10020", "value": "Waiting" }, { "id": "10021", "value": "Ill" }]);
    setup.jira().issues[0].fields[FLAG] = others;
    syncer.sync().await.unwrap();
    assert_eq!(in_jira(&setup, 0), ["10020", "10021", "10019"]);

    flag(&setup, "1", false);
    syncer.sync().await.unwrap();
    assert_eq!(in_jira(&setup, 0), ["10020", "10021"]);
    assert_eq!(shown(&setup), [(true, Some(false))]);
}

#[tokio::test]
async fn only_the_last_choice_is_sent() {
    let (setup, mut syncer) = loaded(jira()).await;
    let version = setup.jira().issues[0].version;
    flag(&setup, "1", true);
    flag(&setup, "1", false);
    assert_eq!(changes(&setup).waiting, 1);
    syncer.sync().await.unwrap();
    assert_eq!(setup.jira().issues[0].version, version);
    assert_eq!(changes(&setup), Changes::default());

    flag(&setup, "1", false);
    flag(&setup, "1", true);
    assert_eq!(changes(&setup).waiting, 1);
    syncer.sync().await.unwrap();
    assert_eq!(in_jira(&setup, 0), ["10019"]);
    assert_eq!(setup.jira().issues[0].version, version + 1);
}

#[tokio::test]
async fn the_last_choice_also_wins_over_another_change_of_the_field() {
    let (setup, mut syncer) = loaded(FakeJira {
        flag_options: vec![("10020", "Waiting"), IMPEDIMENT],
        ..jira()
    })
    .await;
    flag(&setup, "1", true);
    let Edit::Entries(mut both) = setup.store().flag_edit("1", false).unwrap() else {
        panic!("the field has several options");
    };
    both.added = vec![Choice {
        id: "10020".into(),
        name: "Waiting".into(),
    }];
    setup.store().change("1", Edit::Entries(both)).unwrap();
    flag(&setup, "1", true);
    assert_eq!(shown(&setup)[0], (true, Some(true)));
    syncer.sync().await.unwrap();
    assert_eq!(in_jira(&setup, 0), ["10020", "10019"]);
    assert_eq!(changes(&setup), Changes::default());
}

#[tokio::test]
async fn a_lost_answer_does_not_flag_twice() {
    let (setup, _) = loaded(jira()).await;
    setup.jira().loses_responses = true;
    flag(&setup, "1", true);
    restart_and_sync(&setup).await;
    assert_eq!(changes(&setup).waiting, 1);

    setup.jira().loses_responses = false;
    let version = setup.jira().issues[0].version;
    restart_and_sync(&setup).await;
    assert_eq!(setup.jira().issues[0].version, version);
    assert_eq!(in_jira(&setup, 0), ["10019"]);
    assert_eq!(changes(&setup), Changes::default());
}

#[tokio::test]
async fn tells_why_jira_has_refused_it_until_the_user_tries_again() {
    let (setup, mut syncer) = loaded(jira()).await;
    setup.jira().refusal = Some("It is not on the appropriate screen.");
    flag(&setup, "1", true);
    syncer.sync().await.unwrap();
    let rejected = changes(&setup).rejected;
    assert_eq!(
        rejected[0].rejection.reason,
        "It is not on the appropriate screen."
    );
    assert_eq!(shown(&setup)[0], (false, Some(false)));

    setup.jira().refusal = None;
    flag(&setup, "1", true);
    assert!(changes(&setup).rejected.is_empty());
    syncer.sync().await.unwrap();
    assert_eq!(in_jira(&setup, 0), ["10019"]);
}

#[tokio::test]
async fn nobody_can_flag_what_fettle_is_not_sure_about() {
    let other = "customfield_11";
    let unclear = [
        // The form does not say what the options are.
        FakeJira {
            flag: None,
            ..jira()
        },
        FakeJira {
            flag_options: vec![("10020", "Waiting"), ("10021", "Ill")],
            ..jira()
        },
        FakeJira {
            flag_options: vec![IMPEDIMENT, ("10020", IMPEDIMENT.1)],
            ..jira()
        },
        // The only one that is left can mean something else.
        FakeJira {
            flag_meta: Some((
                "allowedValues",
                json!([
                    { "id": "10019", "value": "Impediment", "disabled": true },
                    { "id": "10020", "value": "Waiting" },
                ]),
            )),
            ..jira()
        },
        FakeJira {
            flag_meta: Some(("required", json!(true))),
            ..jira()
        },
        // Two fields can be the one for flags.
        FakeJira {
            custom_fields: vec![
                (FLAG, "Markiert", "multicheckboxes"),
                (other, "Flagged", "multicheckboxes"),
            ],
            ..jira()
        },
        // Jira lets the user change nothing in any of them.
        FakeJira {
            locked: vec![1, 2],
            ..jira()
        },
    ];
    for (index, jira) in unclear.into_iter().enumerate() {
        let (setup, _) = loaded(jira).await;
        assert_eq!(shown(&setup), [(false, None); 2], "{index}");
        let edit = setup.store().flag_edit("1", true);
        assert!(matches!(edit, Err(StoreError::NoFlag)), "{index}");
    }
}

#[tokio::test]
async fn a_locked_issue_cannot_be_flagged_until_it_changes() {
    let (setup, mut syncer) = loaded(FakeJira {
        locked: vec![1],
        ..jira()
    })
    .await;
    assert_eq!(shown(&setup), [(false, None), (false, Some(false))]);
    assert_eq!(setup.details("1").issue.impediment, None);

    // Answers for lists do not say it again.
    syncer.begin_round();
    load_all(&mut syncer, None).await;
    assert_eq!(shown(&setup)[0], (false, None));

    setup.change(|jira| {
        jira.locked.clear();
        jira.issues[0].version += 1;
        jira.issues[0].changed = true;
    });
    sync(&mut syncer).await;
    assert_eq!(shown(&setup)[0], (false, Some(false)));
}

#[tokio::test]
async fn the_form_of_one_issue_tells_the_lists_of_all_others_like_it() {
    let (setup, mut syncer) = chosen(FakeJira {
        issues: vec![
            with_kind(someone_elses(2), "1", Value::Null),
            with_kind(someone_elses(3), "1", Value::Null),
            with_kind(someone_elses(4), "2", Value::Null),
        ],
        ..jira()
    })
    .await;
    // No issue of the user has these types.
    let changed = load_all(&mut syncer, None).await;
    assert!(changed.issues.contains("2") && changed.issues.contains("3"));
    assert_eq!(shown(&setup), [(false, Some(false)); 3]);

    let sql = "DELETE FROM choices WHERE what LIKE 'edit form % 10 1'";
    setup.connection().execute(sql, []).unwrap();
    assert_eq!(shown(&setup)[1], (false, None));
    let loaded = syncer.login().unwrap().issue("2").await.unwrap();
    let changed = loaded.save(&mut setup.store()).unwrap();
    assert!(changed.issues.contains("3") && !changed.issues.contains("4"));
    assert_eq!(shown(&setup)[1], (false, Some(false)));
}

#[tokio::test]
async fn learns_what_version_0_7_0_has_not_saved() {
    let (setup, syncer) = loaded(FakeJira {
        locked: vec![1, 3],
        issues: vec![
            with_kind(mine(1), "1", Value::Null),
            with_kind(someone_elses(2), "1", Value::Null),
            with_kind(someone_elses(3), "2", Value::Null),
        ],
        ..jira()
    })
    .await;
    // The user has opened the locked one.
    let opened = syncer.login().unwrap().issue("1").await.unwrap();
    opened.save(&mut setup.store()).unwrap();
    let as_before = "DELETE FROM choices WHERE what LIKE 'edit form flags %';
        UPDATE issues SET fields = json_remove(fields, '$.isLocked')";
    setup.connection().execute_batch(as_before).unwrap();
    assert_eq!(shown(&setup), [(false, None); 3]);

    // Only the second one has to be loaded for the form of the first two.
    let opened = syncer.login().unwrap().issue("2").await.unwrap();
    opened.save(&mut setup.store()).unwrap();
    assert_eq!(
        shown(&setup),
        [(false, None), (false, Some(false)), (false, None)]
    );

    // Once Jira has said again that the third one is locked, the next start does not ask.
    restart_and_load(&setup).await;
    let path = "/rest/api/3/issue/3";
    let asked = setup.requests_to(path).await;
    restart_and_load(&setup).await;
    assert_eq!(setup.requests_to(path).await, asked);
}

async fn restart_and_load(setup: &Setup) {
    let mut syncer = setup.syncer();
    sync(&mut syncer).await;
    load_all(&mut syncer, None).await;
}

#[tokio::test]
async fn a_refusal_shows_what_jira_does_not_allow() {
    let (setup, mut syncer) = loaded(jira()).await;
    setup.change(|jira| {
        jira.locked = vec![2];
        jira.refusal = Some("It is closed.");
    });
    flag(&setup, "2", true);
    syncer.sync().await.unwrap();
    assert_eq!(shown(&setup), [(false, Some(false)), (false, None)]);

    // The same form is about the other one.
    setup.change(|jira| {
        jira.locked.clear();
        jira.flag_options = vec![("10020", "Waiting"), ("10021", "Ill")];
    });
    syncer.take_changed();
    flag(&setup, "1", true);
    syncer.sync().await.unwrap();
    assert!(syncer.take_changed().issues.contains("2"));
    assert_eq!(shown(&setup), [(false, None); 2]);
}

#[tokio::test]
async fn entries_that_a_later_change_needs_are_still_sent() {
    let (setup, _) = loaded(jira()).await;
    let Edit::Entries(edit) = setup.store().flag_edit("1", true).unwrap() else {
        panic!("the field has several options");
    };
    let change = |added: &[&str], removed: &[&str]| {
        let choices = |ids: &[&str]| {
            let ids = ids.iter().map(|id| (*id).to_owned());
            ids.map(|id| Choice {
                name: id.clone(),
                id,
            })
            .collect()
        };
        let edit = Edit::Entries(EntriesEdit {
            added: choices(added),
            removed: choices(removed),
            ..edit.clone()
        });
        setup.store().change("1", edit).unwrap();
    };
    // Without "b" in between, the field would be empty for a moment. Jira may not allow that.
    change(&["b"], &[]);
    change(&[], &["a"]);
    change(&["c"], &[]);
    change(&[], &["b"]);
    assert_eq!(changes(&setup).waiting, 4);
}
