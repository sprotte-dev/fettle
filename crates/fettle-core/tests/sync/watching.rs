//! Watching issues, which decides what lands in the inbox, with a simulated Jira.

use fettle_core::{
    change::{Changes, Edit},
    issue::{IssueDetails, Watching},
    sync::Syncer,
};
use serde_json::json;

use crate::{
    fake_jira::{FakeIssue, FakeJira, SAM, Setup, mine},
    lists::{chosen, load_all, someone_elses},
    restart_and_sync, sync,
};

/// An issue of the user and one of someone else in a chosen project.
async fn loaded() -> (Setup, Syncer) {
    let (setup, mut syncer) = chosen(FakeJira {
        issues: vec![mine(1), someone_elses(2)],
        ..Default::default()
    })
    .await;
    load_all(&mut syncer, None).await;
    setup.change(|_| {});
    (setup, syncer)
}

fn watch(setup: &Setup, id: &str, is_watching: bool) {
    let edit = Edit::Watching(is_watching);
    setup.store().change(id, edit).unwrap();
}

/// What lists show, by issue: whether the user watches it, and how many people do.
fn shown(setup: &Setup) -> Vec<Option<(bool, u32)>> {
    let saved = setup.saved().into_iter();
    saved
        .map(|issue| {
            let watching = issue.fields.watching?;
            Some((watching.is_watching, watching.count))
        })
        .collect()
}

fn in_jira(setup: &Setup) -> Vec<bool> {
    let jira = setup.jira();
    jira.issues.iter().map(|issue| issue.is_watched).collect()
}

fn changes(setup: &Setup) -> Changes {
    setup.store().changes().unwrap()
}

/// How often Fettle has changed who watches an issue.
async fn requests(setup: &Setup, id: u64) -> usize {
    let path = format!("/rest/api/3/issue/{id}/watchers");
    setup.requests_to(&path).await
}

#[tokio::test]
async fn watching_shows_at_once_and_waits_for_a_connection() {
    let (setup, mut syncer) = loaded().await;
    assert_eq!(shown(&setup), [Some((false, 1)), Some((false, 1))]);
    setup.jira().fails_after_login = true;

    watch(&setup, "1", true);
    watch(&setup, "2", true);
    assert!(syncer.sync().await.is_err());
    assert_eq!(shown(&setup), [Some((true, 2)), Some((true, 2))]);
    let IssueDetails { issue, .. } = setup.details("2");
    let both = Watching {
        is_watching: true,
        count: 2,
    };
    assert_eq!(issue.fields.watching, Some(both));
    assert_eq!(in_jira(&setup), [false, false]);
    assert_eq!(changes(&setup).waiting, 2);

    setup.jira().fails_after_login = false;
    restart_and_sync(&setup).await;
    assert_eq!(in_jira(&setup), [true, true]);
    assert_eq!(shown(&setup), [Some((true, 2)), Some((true, 2))]);
    assert_eq!(changes(&setup), Changes::default());

    watch(&setup, "2", false);
    assert_eq!(shown(&setup)[1], Some((false, 1)));
    restart_and_sync(&setup).await;
    assert_eq!(in_jira(&setup), [true, false]);
    assert_eq!(shown(&setup)[1], Some((false, 1)));
}

#[tokio::test]
async fn only_the_last_choice_counts_even_if_jira_has_decided_otherwise() {
    let (setup, mut syncer) = loaded().await;
    watch(&setup, "1", true);
    watch(&setup, "1", false);
    assert_eq!(changes(&setup).waiting, 1);
    assert_eq!(shown(&setup)[0], Some((false, 1)));

    // Meanwhile, Jira lets the user watch it.
    setup.jira().issues[0].is_watched = true;
    syncer.sync().await.unwrap();
    assert_eq!(in_jira(&setup), [false, false]);
    assert_eq!(requests(&setup, 1).await, 1);
    assert_eq!(changes(&setup), Changes::default());
}

#[tokio::test]
async fn nothing_is_sent_when_jira_has_the_choice_already() {
    let (setup, mut syncer) = loaded().await;
    watch(&setup, "1", true);
    setup.jira().issues[0].is_watched = true;
    syncer.sync().await.unwrap();
    assert_eq!(requests(&setup, 1).await, 0);
    assert_eq!(shown(&setup)[0], Some((true, 2)));
    assert_eq!(changes(&setup), Changes::default());
}

#[tokio::test]
async fn a_lost_answer_does_not_ask_twice() {
    let (setup, _) = loaded().await;
    setup.jira().loses_responses = true;
    watch(&setup, "1", true);
    restart_and_sync(&setup).await;
    assert_eq!(changes(&setup).waiting, 1);

    setup.jira().loses_responses = false;
    restart_and_sync(&setup).await;
    assert_eq!(in_jira(&setup), [true, false]);
    assert_eq!(requests(&setup, 1).await, 1);
    assert_eq!(changes(&setup), Changes::default());
}

#[tokio::test]
async fn an_own_comment_makes_the_user_watch_and_a_later_choice_still_counts() {
    let (setup, mut syncer) = loaded().await;
    let comment = || Edit::Comment("On it".into());
    setup.store().change("1", comment()).unwrap();
    syncer.sync().await.unwrap();
    assert_eq!(shown(&setup)[0], Some((true, 2)));

    watch(&setup, "1", false);
    setup.store().change("1", comment()).unwrap();
    watch(&setup, "1", false);
    syncer.sync().await.unwrap();
    assert_eq!(setup.jira().issues[0].comments.len(), 2);
    assert_eq!(in_jira(&setup), [false, false]);
    assert_eq!(shown(&setup)[0], Some((false, 1)));
    assert_eq!(changes(&setup), Changes::default());
}

#[tokio::test]
async fn tells_why_jira_has_refused_it() {
    let (setup, mut syncer) = loaded().await;
    setup.jira().refusal = Some("You cannot watch this.");
    watch(&setup, "1", true);
    syncer.sync().await.unwrap();
    let changes = changes(&setup);
    assert_eq!(changes.waiting, 0);
    let rejection = &changes.rejected[0].rejection;
    assert_eq!(rejection.reason, "You cannot watch this.");
    assert!(!rejection.is_conflict);
    assert_eq!(shown(&setup)[0], Some((false, 1)));
}

#[tokio::test]
async fn nothing_shows_while_the_site_has_turned_it_off() {
    let (setup, mut syncer) = chosen(FakeJira {
        issues: vec![
            mine(1),
            FakeIssue {
                fields: json!({ "watches": null }),
                ..someone_elses(2)
            },
        ],
        has_no_watching: true,
        ..Default::default()
    })
    .await;
    load_all(&mut syncer, None).await;
    assert_eq!(shown(&setup), [None, None]);
    assert_eq!(setup.details("1").issue.fields.watching, None);

    // The issues themselves do not change.
    setup.change(|jira| {
        jira.has_no_watching = false;
        jira.issues[1].fields = json!({});
    });
    let mut syncer = setup.syncer();
    sync(&mut syncer).await;
    load_all(&mut syncer, None).await;
    sync(&mut syncer).await;
    load_all(&mut syncer, None).await;
    assert_eq!(shown(&setup), [Some((false, 1)), Some((false, 1))]);
}

#[tokio::test]
async fn issues_from_an_older_version_are_loaded_once_more() {
    let (setup, _) = loaded().await;
    let rows = setup.connection().execute(
        "UPDATE issues SET fields = json_remove(fields, '$.watching')",
        [],
    );
    assert_eq!(rows, Ok(2));
    assert_eq!(shown(&setup), [None, None]);

    let mut syncer = setup.syncer();
    sync(&mut syncer).await;
    load_all(&mut syncer, None).await;
    assert_eq!(shown(&setup), [Some((false, 1)), Some((false, 1))]);

    setup.change(|_| {});
    sync(&mut syncer).await;
    load_all(&mut syncer, None).await;
    assert!(setup.jira().loaded.is_empty());
}

#[tokio::test]
async fn the_inbox_follows_the_choice_with_the_next_sync() {
    let (setup, mut syncer) = loaded().await;
    let comment = |jira: &mut FakeJira, id: &str| {
        let paragraph = json!({ "type": "paragraph", "content": [{ "type": "text", "text": id }] });
        let now = jiff::Timestamp::now().to_string();
        let body = json!({ "type": "doc", "content": [paragraph] });
        jira.issues[1].comments.push(json!({
            "id": id, "by": SAM, "created": now, "body": body,
        }));
        jira.issues[1].changed = true;
    };
    let news = |setup: &Setup| -> Vec<String> {
        let inbox = setup.store().inbox().unwrap().into_iter();
        let events = inbox.flat_map(|item| item.events);
        events.map(|event| event.id).collect()
    };

    setup.change(|jira| comment(jira, "5"));
    sync(&mut syncer).await;
    load_all(&mut syncer, None).await;
    assert!(news(&setup).is_empty());

    watch(&setup, "2", true);
    setup.change(|jira| comment(jira, "6"));
    sync(&mut syncer).await;
    load_all(&mut syncer, None).await;
    assert!(news(&setup).contains(&"comment:6".to_owned()));

    let before = news(&setup);
    watch(&setup, "2", false);
    setup.change(|jira| comment(jira, "7"));
    sync(&mut syncer).await;
    load_all(&mut syncer, None).await;
    assert_eq!(news(&setup), before);
}
