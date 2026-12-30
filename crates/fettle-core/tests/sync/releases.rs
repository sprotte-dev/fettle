//! Releases of a project and their issues.

use fettle_core::{
    change::{Edit, EntriesEdit},
    fields::{Choice, Field, FieldType},
    list::{ListId, NewRelease, Release, ReleaseChange, ReleaseIssues},
    sync::Syncer,
};
use jiff::civil::date;
use serde_json::json;

use crate::{
    fake_jira::{FakeIssue, FakeJira, PROJECT, Setup, release},
    lists::{chosen, ids, load_all, someone_elses, state},
    sync,
};

fn list(id: &str) -> ListId {
    ListId::Release(id.into())
}

fn all() -> ListId {
    ListId::Releases(PROJECT.to_string())
}

fn in_release(id: u64, release: &str, status: &str) -> FakeIssue {
    FakeIssue {
        status: status.into(),
        fields: json!({ "fixVersions": [{ "id": release, "name": release }] }),
        ..someone_elses(id)
    }
}

fn saved(setup: &Setup) -> Vec<Release> {
    let mut projects = setup.store().projects().unwrap().into_iter();
    let is_ours = |id: &str| id == PROJECT.to_string();
    projects
        .find(|choice| is_ours(&choice.project.id))
        .unwrap()
        .releases
}

/// Release 1 has an open and a finished issue, release 2 has one issue.
async fn with_releases() -> (Setup, Syncer) {
    let (setup, mut syncer) = chosen(FakeJira {
        issues: vec![
            in_release(1, "1", "2"),
            in_release(2, "1", "3"),
            in_release(3, "2", "1"),
        ],
        releases: vec![release(1, "Winter"), release(2, "Spring")],
        ..Default::default()
    })
    .await;
    load_all(&mut syncer, None).await;
    for id in ["1", "2"] {
        load_all(&mut syncer, Some(&list(id))).await;
    }
    (setup, syncer)
}

#[tokio::test]
async fn a_project_has_its_releases_and_an_opened_one_its_issues() {
    let (setup, _) = with_releases().await;

    let releases = saved(&setup);
    let names: Vec<_> = releases.iter().map(|release| &release.name).collect();
    assert_eq!(names, ["Winter", "Spring"]);
    let expected = ReleaseIssues {
        to_do: 0,
        in_progress: 1,
        done: 1,
    };
    assert_eq!(releases[0].issues, expected);
    assert_eq!(ids(&setup, &list("1")), ["1", "2"]);
    assert_eq!(ids(&setup, &list("2")), ["3"]);

    // They leave together with their project.
    let changed = setup
        .store()
        .choose_project(&PROJECT.to_string(), false)
        .unwrap();
    assert!(changed.lists.contains(&list("1")) && changed.lists.contains(&all()));
    assert!(saved(&setup).is_empty());
}

#[tokio::test]
async fn an_issue_changes_its_release_before_jira_knows() {
    let (setup, mut syncer) = with_releases().await;
    let choice = |id: &str| Choice {
        id: id.into(),
        name: id.into(),
    };
    let edit = Edit::Entries(EntriesEdit {
        field: Field {
            id: "fixVersions".into(),
            name: "Fix versions".into(),
            kind: FieldType::Versions,
        },
        added: vec![choice("2")],
        removed: vec![choice("1")],
    });
    setup.store().change("1", edit).unwrap();
    assert_eq!(ids(&setup, &list("1")), ["2"]);
    assert_eq!(ids(&setup, &list("2")), ["1", "3"]);

    // It also stays there once the change is sent, long before the lists are compared again.
    let changed = sync(&mut syncer).await;
    assert_eq!(setup.store().changes().unwrap().waiting, 0);
    assert!(changed.lists.contains(&list("1")) && changed.lists.contains(&list("2")));
    assert_eq!(ids(&setup, &list("1")), ["2"]);
    assert_eq!(ids(&setup, &list("2")), ["1", "3"]);
}

#[tokio::test]
async fn finishing_a_release_can_move_its_open_issues() {
    let (setup, mut syncer) = with_releases().await;
    let login = syncer.login().unwrap();
    assert_eq!(login.count_unresolved("1").await.unwrap(), 1);

    let change = ReleaseChange {
        is_released: Some(true),
        date: Some(Some(date(2027, 1, 31))),
        move_open_to: Some("2".into()),
        ..Default::default()
    };
    let outcome = login.change_release("1", &change).await.unwrap();
    assert!(outcome.save(&mut setup.store()).unwrap().projects);
    let finished = &saved(&setup)[0];
    assert!(finished.is_released);
    assert_eq!(finished.date, Some(date(2027, 1, 31)));
    // The answer does not say how many issues are left. Until Jira tells, the old number stays.
    assert_eq!(finished.issues.in_progress, 1);

    syncer.begin_round();
    let visible = [all(), list("1"), list("2")];
    while syncer.load_next(&visible).await.unwrap() {}
    assert_eq!(saved(&setup)[0].issues.in_progress, 0);
    assert_eq!(ids(&setup, &list("1")), ["2"]);
    assert_eq!(ids(&setup, &list("2")), ["1", "3"]);
}

#[tokio::test]
async fn only_what_the_user_changes_is_sent() {
    let (setup, syncer) = with_releases().await;
    setup.change(|jira| jira.releases[0]["description"] = "By someone else".into());
    let login = syncer.login().unwrap();
    let new = NewRelease {
        name: "Summer".into(),
        ..Default::default()
    };
    let outcome = login
        .create_release(&PROJECT.to_string(), &new)
        .await
        .unwrap();
    outcome.save(&mut setup.store()).unwrap();
    // As the window sends it: no day is something else than an unchanged one.
    let change = serde_json::from_value(json!({ "name": "Winter 2027", "date": null })).unwrap();
    let outcome = login.change_release("1", &change).await.unwrap();
    outcome.save(&mut setup.store()).unwrap();

    let sent = setup.jira().releases[0].clone();
    assert_eq!(
        (&sent["name"], &sent["releaseDate"]),
        (&json!("Winter 2027"), &json!(null))
    );
    assert!(sent.get("startDate").is_none());
    let releases = saved(&setup);
    let names: Vec<_> = releases.iter().map(|release| &release.name).collect();
    assert_eq!(names, ["Winter 2027", "Spring", "Summer"]);
    assert_eq!(releases[0].description, "By someone else");
}

#[tokio::test]
async fn a_deleted_release_leaves_and_its_issues_move() {
    let (setup, mut syncer) = with_releases().await;
    let login = syncer.login().unwrap();
    let outcome = login.delete_release("1", Some("2")).await.unwrap();
    let changed = outcome.save(&mut setup.store()).unwrap();
    assert!(changed.lists.contains(&list("1")));
    assert_eq!(saved(&setup).len(), 1);

    syncer.begin_round();
    load_all(&mut syncer, Some(&list("2"))).await;
    assert_eq!(ids(&setup, &list("2")), ["1", "2", "3"]);

    // Someone else can delete one as well.
    setup.change(|jira| jira.releases.clear());
    syncer.begin_round();
    let changed = load_all(&mut syncer, Some(&all())).await;
    assert!(changed.projects && changed.lists.contains(&list("2")));
    assert!(saved(&setup).is_empty());
}

#[tokio::test]
async fn a_refusal_changes_nothing() {
    let (setup, syncer) = with_releases().await;
    setup.change(|jira| jira.refuses_edits = true);
    let change = ReleaseChange {
        is_archived: Some(true),
        ..Default::default()
    };
    let answer = syncer.login().unwrap().change_release("1", &change).await;
    let Err(error) = answer else {
        panic!("Jira has refused it")
    };
    assert!(error.to_string().contains("project admin rights"));
    assert!(!saved(&setup)[0].is_archived);
}

#[tokio::test]
async fn only_a_release_on_the_screen_keeps_loading() {
    let (setup, _) = with_releases().await;
    setup.change(|jira| {
        jira.releases.push(release(3, "Summer"));
        jira.issues.push(in_release(4, "1", "1"));
    });
    // After a restart, everything is due that is not from today.
    let mut syncer = setup.syncer();
    sync(&mut syncer).await;
    load_all(&mut syncer, None).await;
    assert_eq!(saved(&setup).len(), 2);
    assert_eq!(ids(&setup, &list("1")), ["1", "2"]);

    // The user's own change can have an effect on the others, even if they leave the page at once.
    let change = ReleaseChange {
        is_archived: Some(true),
        ..Default::default()
    };
    let outcome = syncer.login().unwrap().change_release("2", &change).await;
    let outcome = outcome.unwrap();
    outcome.save(&mut setup.store()).unwrap();
    // Each of several changes in a row has to be noticed by a sync that is already waiting.
    let before = state(&setup, &all());
    outcome.save(&mut setup.store()).unwrap();
    assert_ne!(state(&setup, &all()), before);
    let mut syncer = setup.syncer();
    sync(&mut syncer).await;
    load_all(&mut syncer, None).await;
    assert_eq!(saved(&setup).len(), 3);
    assert_eq!(ids(&setup, &list("1")), ["1", "2"]);

    load_all(&mut syncer, Some(&list("1"))).await;
    assert_eq!(ids(&setup, &list("1")), ["1", "2", "4"]);
}

#[tokio::test]
async fn issues_of_a_release_leave_when_nobody_looks_at_it_for_long() {
    let (setup, _) = with_releases().await;
    setup
        .connection()
        .execute(
            "UPDATE lists SET state = json_set(state, '$.synced', '2026-01-01T00:00:00Z')
             WHERE name ->> 'kind' = 'release' AND name ->> 'id' = '1'",
            [],
        )
        .unwrap();
    let changed = setup
        .store()
        .choose_project(&PROJECT.to_string(), true)
        .unwrap();
    assert!(changed.lists.contains(&list("1")) && !changed.lists.contains(&list("2")));
    assert_eq!(saved(&setup).len(), 2);
}
