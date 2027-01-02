//! Projects, boards and single issues from a simulated Jira.

use std::slice;

use fettle_core::{
    change::{Edit, NewStatus},
    fields::{Choice, FieldValue, FilledField},
    issue::Resolution,
    jira::JiraError,
    list::{BoardKind, ListId, ListState, Swimlanes},
    store::Changed,
    sync::{SyncError, Syncer, lookup},
};

use serde_json::json;

use crate::{
    fake_jira::{
        FakeFilter, FakeIssue, FakeJira, PROJECT, SAM, SWIMLANES, Setup, me, mine, status,
    },
    in_sprint, sync,
};

pub(super) fn project() -> ListId {
    ListId::Project(PROJECT.to_string())
}

fn board(id: u64) -> ListId {
    ListId::Board(id.to_string())
}

pub fn someone_elses(id: u64) -> FakeIssue {
    FakeIssue {
        assignee: Some(SAM.into()),
        ..mine(id)
    }
}

/// One issue of the user, the others belong to someone else.
fn issues(count: u64) -> Vec<FakeIssue> {
    let others = (2..=count).map(someone_elses);
    [mine(1)].into_iter().chain(others).collect()
}

/// The user has chosen the project, but it is not loaded yet.
pub(super) async fn chosen(jira: FakeJira) -> (Setup, Syncer) {
    let setup = Setup::new(jira).await;
    let mut syncer = setup.syncer();
    sync(&mut syncer).await;
    load_all(&mut syncer, None).await;
    choose(&setup, true);
    (setup, syncer)
}

pub async fn load_all(syncer: &mut Syncer, visible: Option<&ListId>) -> Changed {
    while syncer
        .load_next(visible.map_or(&[], slice::from_ref))
        .await
        .unwrap()
    {}
    syncer.take_changed()
}

/// Loads 400 new issues in addition to the one already saved.
async fn load_first_part(setup: &Setup, syncer: &mut Syncer) {
    while ids(setup, &project()).len() < 400 {
        assert!(syncer.load_next(&[]).await.unwrap());
    }
    assert_eq!(ids(setup, &project()).len(), 401);
}

fn choose(setup: &Setup, is_chosen: bool) -> Changed {
    let id = PROJECT.to_string();
    setup.store().choose_project(&id, is_chosen).unwrap()
}

pub fn ids(setup: &Setup, list: &ListId) -> Vec<String> {
    let issues = setup.store().list(list).unwrap().issues;
    issues.into_iter().map(|issue| issue.id).collect()
}

pub fn state(setup: &Setup, list: &ListId) -> ListState {
    setup.store().list(list).unwrap().state
}

#[tokio::test]
async fn a_chosen_project_loads_what_a_list_shows_and_details_on_demand() {
    let (setup, mut syncer) = chosen(FakeJira {
        issues: issues(2),
        boards: vec![(5, "kanban")],
        ..Default::default()
    })
    .await;
    assert_eq!(setup.saved_ids(), ["1"]);

    syncer.load_next(&[]).await.unwrap();
    assert!(syncer.take_changed().lists.contains(&project()));
    assert!(state(&setup, &project()).is_loading);
    let changed = load_all(&mut syncer, None).await;

    assert!(changed.projects);
    assert_eq!(
        setup.store().projects().unwrap()[0].boards[0].name,
        "Board 5"
    );
    assert_eq!(ids(&setup, &project()), ["1", "2"]);
    let loaded = state(&setup, &project());
    assert!(!loaded.is_loading && loaded.synced.is_some());
    // The issue of the user keeps its details, the other one does not pretend to be empty.
    assert!(setup.details("1").details_from.is_some());
    assert_eq!(setup.details("2").details_from, None);
    assert_eq!(setup.details("2").transitions, None);

    let login = syncer.login().unwrap();
    let details = login.issue("2").await.unwrap();
    let changed = details.save(&mut setup.store()).unwrap();
    assert!(changed.lists.contains(&project()));
    assert!(setup.details("2").details_from.is_some());
}

#[tokio::test]
async fn a_list_issue_gets_details_at_the_version_that_confirms_an_edit() {
    let (setup, mut syncer) = chosen(FakeJira {
        issues: issues(2),
        ..Default::default()
    })
    .await;
    load_all(&mut syncer, None).await;
    setup
        .store()
        .change("2", Edit::Assignee(Some(crate::fake_jira::me())))
        .unwrap();
    setup.change(|jira| {
        jira.issues[1].assignee = Some(crate::fake_jira::ME.into());
        jira.issues[1].version += 1;
        jira.issues[1].changed = true;
    });
    // The project refresh sees the edit while it is still waiting to be sent.
    syncer.begin_round();
    load_all(&mut syncer, Some(&project())).await;
    let listed = setup.details("2");
    assert_eq!(listed.details_from, None);

    setup.change(|jira| jira.fails_to_search = true);
    assert!(syncer.sync().await.is_err());

    assert_eq!(setup.store().changes().unwrap().waiting, 0);
    assert_eq!(ids(&setup, &ListId::Mine), ["2", "1"]);
    let confirmed = setup.details("2");
    assert_eq!(confirmed.issue.updated, listed.issue.updated);
    assert_eq!(confirmed.details_from, Some(listed.issue.updated));
    assert!(confirmed.transitions.is_some());
}

#[tokio::test]
async fn a_list_issue_keeps_sent_comments_when_loading_details_fails() {
    let (setup, mut syncer) = chosen(FakeJira {
        issues: issues(2),
        ..Default::default()
    })
    .await;
    load_all(&mut syncer, None).await;
    assert_eq!(setup.details("2").details_from, None);

    setup.change(|jira| {
        jira.issues[1]
            .comments
            .push(serde_json::json!({ "body": "Earlier" }));
    });
    for (index, text) in ["First", "Second"].into_iter().enumerate() {
        setup.change(|jira| {
            jira.breaks_after_change = true;
            jira.breaks_at = None;
        });
        setup
            .store()
            .change("2", Edit::Comment(text.into()))
            .unwrap();
        syncer.sync().await.unwrap();

        assert_eq!(setup.store().changes().unwrap().waiting, 0);
        let details = setup.details("2");
        assert_eq!(details.details_from, None);
        assert_eq!(details.comment_count as usize, index + 1);
        assert_eq!(details.comments.len(), index + 1);
        assert_eq!(details.comments[index].id, format!("c{}", index + 1));
        assert!(!details.comments[index].is_waiting);
    }

    setup.change(|jira| jira.breaks_at = None);
    let loaded = syncer.login().unwrap().issue("2").await.unwrap();
    loaded.save(&mut setup.store()).unwrap();
    let details = setup.details("2");
    assert_eq!(details.details_from, Some(details.issue.updated));
    assert_eq!(details.comment_count, 3);
    assert_eq!(details.comments.len(), 3);
    assert_eq!(details.comments[0].id, "c0");
}

#[tokio::test]
async fn a_large_project_continues_after_a_restart_and_lets_changes_through() {
    let (setup, mut syncer) = chosen(FakeJira {
        issues: issues(900),
        ..Default::default()
    })
    .await;
    load_first_part(&setup, &mut syncer).await;

    setup
        .store()
        .change("1", Edit::Status(status("2").into()))
        .unwrap();
    sync(&mut syncer).await;
    assert_eq!(setup.jira().issues[0].status, "2");

    let mut restarted = setup.syncer();
    sync(&mut restarted).await;
    setup.change(|_| {});
    while setup.jira().loaded.is_empty() {
        assert!(restarted.load_next(&[]).await.unwrap());
    }
    // What is missing comes first.
    assert!(!setup.jira().loaded.contains(&"2".to_owned()));
    load_all(&mut restarted, None).await;
    assert_eq!(ids(&setup, &project()).len(), 900);
}

#[tokio::test]
async fn later_only_changed_issues_are_loaded_and_missing_ones_leave() {
    let (setup, mut syncer) = chosen(FakeJira {
        issues: issues(4),
        ..Default::default()
    })
    .await;
    load_all(&mut syncer, None).await;

    setup.change(|jira| {
        jira.issues[1].summary = "Order more tea";
        jira.issues[1].changed = true;
        jira.issues.remove(3);
    });
    // Nobody looks at the project, so it can wait.
    sync(&mut syncer).await;
    assert_eq!(load_all(&mut syncer, None).await, Changed::default());

    let changed = load_all(&mut syncer, Some(&project())).await;
    // Once for the inbox and once for the project.
    assert_eq!(setup.jira().loaded, ["2", "2"]);
    assert!(changed.issues.contains("2") && changed.issues.contains("4"));
    assert_eq!(ids(&setup, &project()), ["1", "2", "3"]);
    // Once per round is enough.
    assert!(!syncer.load_next(&[project()]).await.unwrap());
    assert_eq!(syncer.take_changed(), Changed::default());

    let changed = choose(&setup, false);
    assert!(changed.projects && changed.lists.contains(&project()));
    assert_eq!(setup.saved_ids(), ["1"]);
}

#[tokio::test]
async fn a_kanban_board_keeps_the_order_and_has_the_status_changes() {
    let (setup, mut syncer) = chosen(FakeJira {
        issues: vec![someone_elses(3), mine(1), someone_elses(2)],
        boards: vec![(5, "kanban"), (6, "simple")],
        ..Default::default()
    })
    .await;
    load_all(&mut syncer, None).await;
    // Boards wait until they are opened.
    assert_eq!(setup.store().board("5").unwrap().unwrap().columns, None);

    load_all(&mut syncer, Some(&board(5))).await;

    assert_eq!(ids(&setup, &board(5)), ["3", "1", "2"]);
    let saved = setup.store().board("5").unwrap().unwrap();
    assert_eq!(saved.kind, BoardKind::Kanban);
    let columns = saved.columns.unwrap();
    assert_eq!(columns[0].status_ids, Vec::<String>::new());
    assert_eq!(columns[1].status_ids, ["1"]);
    assert_eq!(setup.details("2").transitions.unwrap().len(), 3);
    assert_eq!(setup.details("2").details_from, None);
    // A board of a team-managed project does not say that it has sprints.
    let simple = setup.store().board("6").unwrap().unwrap();
    assert_eq!(simple.kind, BoardKind::Scrum);
}

#[tokio::test]
async fn a_board_has_the_swimlanes_of_jira() {
    let lane = |id: u64, name: &str, issue_ids: &[u64], position: u64| {
        json!({
            "id": id, "name": name, "issueIds": issue_ids, "position": position,
            "defaultSwimlane": name == "Everything Else",
        })
    };
    let (setup, mut syncer) = chosen(FakeJira {
        issues: issues(3),
        boards: vec![(5, "kanban")],
        swimlanes: json!({
            "swimlaneStrategy": "custom",
            "customSwimlanesData": {
                "swimlanes": [
                    lane(9, "Everything Else", &[3], 2),
                    lane(8, "Later", &[], 1),
                    lane(7, "Urgent", &[2, 1], 0),
                ],
            },
        }),
        ..Default::default()
    })
    .await;
    let mut load = async |setup: &Setup| {
        syncer.begin_round();
        load_all(&mut syncer, Some(&board(5))).await;
        assert_eq!(state(setup, &board(5)).error, None);
        setup.store().board("5").unwrap().unwrap().swimlanes
    };

    let lanes = load(&setup).await;
    let Some(Swimlanes::Queries { lanes: found, rest }) = &lanes else {
        panic!("{lanes:?}");
    };
    assert_eq!(rest, "Everything Else");
    let found: Vec<_> = found
        .iter()
        .map(|lane| (lane.name.as_str(), lane.issue_ids.join(",")))
        .collect();
    let expected = [("Urgent", "2,1"), ("Later", "")];
    assert_eq!(found, expected.map(|(name, ids)| (name, ids.into())));

    // They stay during an outage.
    setup.change(|jira| jira.failing = Some((SWIMLANES, 503)));
    assert_eq!(load(&setup).await, lanes);

    setup.change(|jira| {
        jira.failing = None;
        jira.swimlanes = json!({ "swimlaneStrategy": "assigneeUnassignedFirst" });
    });
    let unassigned_first = true;
    assert_eq!(
        load(&setup).await,
        Some(Swimlanes::Assignee { unassigned_first })
    );
    // Jira can change this answer or refuse it, and the board still works.
    setup.change(|jira| jira.swimlanes = json!("new"));
    assert_eq!(load(&setup).await, None);
    setup.change(|jira| jira.failing = Some((SWIMLANES, 401)));
    assert_eq!(load(&setup).await, None);
}

#[tokio::test]
async fn every_list_on_the_screen_is_checked_in_every_round() {
    let (setup, mut syncer) = chosen(FakeJira {
        issues: issues(3),
        boards: vec![(5, "kanban"), (6, "kanban")],
        ..Default::default()
    })
    .await;
    // A dashboard can also have a list that is gone.
    let visible = [board(99), project(), board(5)];
    while syncer.load_next(&visible).await.unwrap() {}
    assert_eq!(ids(&setup, &board(5)).len(), 3);

    setup.change(|jira| {
        jira.issues.pop();
    });
    sync(&mut syncer).await;
    while syncer.load_next(&visible).await.unwrap() {}

    assert_eq!(ids(&setup, &project()), ["1", "2"]);
    assert_eq!(ids(&setup, &board(5)), ["1", "2"]);
    // Nobody has opened this one.
    assert_eq!(setup.store().board("6").unwrap().unwrap().columns, None);
}

/// Every round is over after a few parts, like on a slow site.
async fn short_rounds(syncer: &mut Syncer, visible: &[ListId], rounds: usize, parts: usize) {
    for _ in 0..rounds {
        sync(syncer).await;
        for _ in 0..parts {
            match syncer.load_next(visible).await {
                Ok(_) | Err(SyncError::Jira(JiraError::RateLimited { .. })) => {}
                Err(error) => panic!("{error}"),
            }
        }
    }
}

#[tokio::test]
async fn everything_gets_its_turn_when_every_round_is_too_short() {
    // Nothing that fails again and again may hold up the rest.
    everything_gets_its_turn(("priority/search", 503)).await;
    everything_gets_its_turn(("priority/search", 429)).await;
    everything_gets_its_turn(("/rest/agile/1.0/board/5/configuration", 429)).await;
}

async fn everything_gets_its_turn(failing: (&'static str, u16)) {
    let (setup, mut syncer) = chosen(FakeJira {
        issues: issues(2),
        boards: vec![(5, "kanban"), (6, "kanban"), (7, "kanban")],
        filters: vec![FakeFilter {
            id: 100,
            name: "All",
            is_favourite: false,
            jql: "",
            issues: vec![1, 2, 3],
        }],
        ..Default::default()
    })
    .await;
    load_all(&mut syncer, None).await;
    let visible = [board(5), board(6), board(7)];
    let hidden = ListId::Filter("100".into());
    setup.store().choose_filter("100", "All", true).unwrap();

    setup.change(|jira| {
        jira.failing = Some(failing);
        jira.issues.push(FakeIssue {
            changed: true,
            is_watched: true,
            comments: vec![json!({
                "id": "5", "by": SAM, "created": jiff::Timestamp::now().to_string(),
                "body": { "type": "doc", "content": [] },
            })],
            ..someone_elses(3)
        });
    });
    let mut syncer = setup.syncer();
    short_rounds(&mut syncer, &visible, 80, 1).await;

    for list in visible[1..].iter().chain([&hidden]) {
        let is_loaded = state(&setup, list).synced.is_some();
        assert!(is_loaded, "{list:?} despite {failing:?}");
    }
    assert_eq!(setup.store().inbox().unwrap().len(), 1);
}

#[tokio::test]
async fn lists_on_the_screen_take_turns_and_come_first() {
    let (setup, mut syncer) = chosen(FakeJira {
        issues: issues(2),
        boards: vec![(5, "kanban"), (6, "kanban"), (7, "kanban")],
        ..Default::default()
    })
    .await;
    load_all(&mut syncer, None).await;
    let visible = [board(5), board(6), board(7)];
    // Too short for all three of them.
    short_rounds(&mut syncer, &visible, 12, 2).await;
    for list in &visible {
        assert!(state(&setup, list).synced.is_some(), "{list:?}");
    }

    // With enough time, nothing comes before them.
    while syncer.load_next(&visible).await.unwrap() {}
    let synced = || visible.each_ref().map(|list| state(&setup, list).synced);
    let before = synced();
    sync(&mut syncer).await;
    let inbox = state(&setup, &ListId::Inbox).synced;
    while synced().iter().zip(&before).any(|(now, old)| now == old) {
        assert!(syncer.load_next(&visible).await.unwrap());
        assert_eq!(state(&setup, &ListId::Inbox).synced, inbox);
    }
}

#[tokio::test]
async fn an_issue_that_jira_cannot_send_is_tried_again_and_holds_nothing_up() {
    let (setup, mut syncer) = chosen(FakeJira {
        issues: issues(3),
        ..Default::default()
    })
    .await;
    load_all(&mut syncer, None).await;

    setup.change(|jira| {
        for issue in &mut jira.issues[1..] {
            issue.summary = "Order more tea";
            issue.version += 1;
            issue.changed = true;
        }
        jira.breaks_at = Some(2);
        jira.fails_to_retry = true;
    });
    sync(&mut syncer).await;
    load_all(&mut syncer, Some(&project())).await;
    let summaries = || {
        let saved = setup.saved().into_iter();
        saved.map(|issue| issue.summary).collect::<Vec<_>>()
    };
    let (old, new) = ("Kettle does not whistle", "Order more tea");
    assert_eq!(summaries(), [old, old, new]);
    let incomplete = state(&setup, &project());
    assert!(incomplete.synced.is_some() && !incomplete.is_loading);
    assert!(incomplete.error.unwrap().contains("complete"));

    // By now, a search for the latest changes does not find it any more.
    setup.change(|jira| jira.breaks_at = None);
    let mut restarted = setup.syncer();
    sync(&mut restarted).await;
    load_all(&mut restarted, Some(&project())).await;
    assert_eq!(summaries(), [old, new, new]);
    // Once for the inbox and once for the project.
    assert_eq!(setup.jira().loaded, ["2", "2"]);
    assert_eq!(state(&setup, &project()).error, None);
}

#[tokio::test]
async fn a_project_without_a_board_has_a_column_for_every_status() {
    let (setup, mut syncer) = chosen(FakeJira {
        issues: issues(2),
        ..Default::default()
    })
    .await;
    let board = |setup: &Setup| {
        let id = PROJECT.to_string();
        setup.store().project_board(&id).unwrap().unwrap()
    };
    assert_eq!(board(&setup).columns, None);

    let changed = load_all(&mut syncer, None).await;

    assert!(changed.lists.contains(&project()));
    let columns = board(&setup).columns.unwrap();
    let ids: Vec<_> = columns
        .iter()
        .map(|column| &column.status_ids[..])
        .collect();
    assert_eq!(ids, [["1"], ["2"], ["3"]]);

    // An older version of Fettle has saved the project without them.
    let clear = "UPDATE projects SET statuses = NULL";
    setup.connection().execute(clear, []).unwrap();
    // Those of the saved issues are there meanwhile.
    assert_eq!(board(&setup).columns.unwrap().len(), 1);
    syncer.begin_round();
    load_all(&mut syncer, Some(&project())).await;
    assert_eq!(board(&setup).columns.unwrap().len(), 3);

    // Jira refuses them later on.
    setup.change(|jira| jira.failing = Some(("project/10/statuses", 403)));
    // The next check is a full one, like once a day.
    let expire = "UPDATE lists SET state = json_remove(state, '$.fullySynced')";
    setup.connection().execute(expire, []).unwrap();
    syncer.begin_round();
    load_all(&mut syncer, Some(&project())).await;
    assert_eq!(board(&setup).columns.unwrap().len(), 3);

    choose(&setup, false);
    let id = PROJECT.to_string();
    assert_eq!(setup.store().project_board(&id).unwrap(), None);
}

#[tokio::test]
async fn a_scrum_board_shows_its_running_sprints() {
    let (setup, mut syncer) = chosen(FakeJira {
        issues: vec![mine(1), in_sprint(2, 8), in_sprint(3, 7)],
        boards: vec![(5, "scrum")],
        has_sprint_field: true,
        ..Default::default()
    })
    .await;
    load_all(&mut syncer, Some(&board(5))).await;
    assert_eq!(setup.details("2").transitions, None);

    setup.change(|jira| jira.active_sprints = vec![7, 8]);
    sync(&mut syncer).await;
    load_all(&mut syncer, Some(&board(5))).await;

    let sprints = setup.store().board("5").unwrap().unwrap().sprints;
    let sprints: Vec<_> = sprints
        .iter()
        .map(|sprint| (sprint.name.as_str(), sprint.issue_ids.join(" ")))
        .collect();
    assert_eq!(
        sprints,
        [("Sprint 7", "3".into()), ("Sprint 8", "2".into())]
    );
    assert_eq!(ids(&setup, &board(5)), ["3", "2"]);

    // This one was saved without its status changes until its sprint started.
    assert!(setup.details("2").transitions.is_some());

    // Sprint 70 does not include the issues of sprint 7.
    setup.change(|jira| jira.active_sprints = vec![70]);
    sync(&mut syncer).await;
    load_all(&mut syncer, Some(&board(5))).await;
    assert!(ids(&setup, &board(5)).is_empty());

    // Between two sprints the board is empty.
    setup.change(|jira| jira.active_sprints.clear());
    sync(&mut syncer).await;
    load_all(&mut syncer, Some(&board(5))).await;
    assert!(ids(&setup, &board(5)).is_empty());
    assert_eq!(state(&setup, &board(5)).error, None);
}

#[tokio::test]
async fn the_board_limit_prioritizes_other_columns_across_sprints_and_marks_omissions() {
    let mut issues: Vec<_> = (1..=1000).map(|id| in_sprint(id, 7)).collect();
    issues.push(FakeIssue {
        status: "2".into(),
        ..in_sprint(1001, 8)
    });
    issues.push(in_sprint(1002, 9));
    let (setup, mut syncer) = chosen(FakeJira {
        issues,
        boards: vec![(5, "scrum")],
        active_sprints: vec![7, 8, 9, 10],
        has_sprint_field: true,
        ..Default::default()
    })
    .await;
    load_all(&mut syncer, Some(&board(5))).await;

    let sprints = setup.store().board("5").unwrap().unwrap().sprints;
    assert_eq!(ids(&setup, &board(5)).len(), 1000);
    assert!(state(&setup, &board(5)).is_shortened);
    assert_eq!(sprints[0].issue_ids.len(), 999);
    assert!(sprints[0].is_shortened);
    assert_eq!(sprints[1].issue_ids, ["1001"]);
    assert!(!sprints[1].is_shortened);
    assert!(sprints[2].issue_ids.is_empty() && sprints[2].is_shortened);
    assert!(sprints[3].issue_ids.is_empty() && !sprints[3].is_shortened);

    // Even the later columns can exceed the limit.
    setup.change(|jira| {
        for issue in &mut jira.issues[..1000] {
            issue.status = "2".into();
        }
    });
    sync(&mut syncer).await;
    load_all(&mut syncer, Some(&board(5))).await;
    let sprints = setup.store().board("5").unwrap().unwrap().sprints;
    assert_eq!(sprints[0].issue_ids.len(), 1000);
    assert!(!sprints[0].is_shortened);
    assert!(sprints[1].issue_ids.is_empty() && sprints[1].is_shortened);
}

#[tokio::test]
async fn only_the_first_column_of_a_large_board_is_shortened() {
    let mut issues = issues(1100);
    for issue in &mut issues[1040..] {
        issue.status = "2".into();
    }
    let (setup, mut syncer) = chosen(FakeJira {
        issues,
        boards: vec![(5, "kanban")],
        ..Default::default()
    })
    .await;

    load_all(&mut syncer, Some(&board(5))).await;

    assert!(state(&setup, &board(5)).is_shortened);
    let issues = setup.store().list(&board(5)).unwrap().issues;
    let count = |id: &str| issues.iter().filter(|issue| issue.status.id == id).count();
    assert_eq!((count("1"), count("2")), (940, 60));
}

#[tokio::test]
async fn a_list_that_fails_does_not_affect_the_others() {
    let (setup, mut syncer) = chosen(FakeJira {
        issues: issues(2),
        boards: vec![(5, "kanban"), (6, "kanban")],
        forbidden_board: Some(5),
        ..Default::default()
    })
    .await;

    load_all(&mut syncer, Some(&board(5))).await;
    let error = state(&setup, &board(5)).error.unwrap();
    assert!(error.contains("not allowed to see this board"), "{error}");
    load_all(&mut syncer, Some(&board(6))).await;
    assert_eq!(ids(&setup, &board(6)).len(), 2);
    assert_eq!(ids(&setup, &project()).len(), 2);

    setup.change(|jira| jira.forbidden_board = None);
    sync(&mut syncer).await;
    load_all(&mut syncer, Some(&board(5))).await;
    assert_eq!(state(&setup, &board(5)).error, None);
}

#[tokio::test]
async fn an_issue_can_be_finished_with_the_resolution_jira_requires() {
    let (setup, mut syncer) = chosen(FakeJira {
        issues: issues(1),
        asks_for_resolution: true,
        ..Default::default()
    })
    .await;

    // Looked up in advance, so that it works offline.
    let transitions = setup.details("1").transitions.unwrap();
    let done = transitions.iter().find(|way| way.to.id == "3").unwrap();
    assert!(!done.has_unknown_form && !done.needs_input);
    let fixed = Resolution {
        id: "7".into(),
        name: "Fixed".into(),
    };
    assert_eq!(done.resolutions[0], fixed);
    // The next answer for a list does not know the form, which changes nothing.
    setup.change(|jira| jira.issues[0].changed = true);
    sync(&mut syncer).await;
    assert_eq!(setup.details("1").transitions.unwrap(), transitions);

    let finish = |resolution| {
        let status = status("3");
        Edit::Status(NewStatus {
            resolution,
            ..status.into()
        })
    };
    setup.store().change("1", finish(None)).unwrap();
    sync(&mut syncer).await;
    let rejected = setup.store().changes().unwrap().rejected;
    assert!(rejected[0].rejection.reason.contains("needs a resolution"));
    assert!(rejected[0].rejection.is_incomplete);

    setup.store().change("1", finish(Some(fixed))).unwrap();
    sync(&mut syncer).await;
    assert_eq!(setup.jira().issues[0].status, "3");
    assert_eq!(setup.jira().issues[0].fields["resolution"]["id"], "7");
}

#[tokio::test]
async fn an_issue_can_be_finished_with_the_fields_jira_requires() {
    let custom = |name: &str, kind: &str| {
        json!({
            "name": name,
            "required": true,
            "operations": ["set"],
            "schema": {
                "type": "any",
                "custom": format!("com.atlassian.jira.plugin.system.customfieldtypes:{kind}"),
            },
        })
    };
    let mut severity = custom("Severity", "select");
    severity["allowedValues"] = json!([{ "id": "1", "value": "Harmless" }]);
    let (setup, mut syncer) = chosen(FakeJira {
        issues: vec![FakeIssue {
            fields: json!({ "issuetype": { "id": "1", "name": "Task", "subtask": false } }),
            ..mine(1)
        }],
        asks_for_resolution: true,
        asks_for_fields: json!({
            "customfield_7": custom("Reviewer", "multiuserpicker"),
            "customfield_8": severity,
            "summary": { "name": "Summary", "required": true },
            "assignee": { "name": "Assignee", "required": true, "operations": ["set"] },
        }),
        ..Default::default()
    })
    .await;

    let done = || {
        let transitions = setup.details("1").transitions.unwrap();
        transitions
            .into_iter()
            .find(|way| way.to.id == "3")
            .unwrap()
    };
    // The issue has an assignee, and every issue has a summary.
    let asked = done().fields;
    let ids: Vec<_> = asked.iter().map(|required| &*required.field.id).collect();
    assert_eq!(ids, ["customfield_7", "customfield_8"]);
    assert!(!done().needs_input);
    let options = setup.store().field_options("1", "customfield_8").unwrap();
    assert_eq!(options.unwrap()[0].choice.name, "Harmless");

    let fixed = done().resolutions[0].clone();
    let filled = |index: usize, value| FilledField {
        field: asked[index].field.clone(),
        value,
    };
    let reviewer = filled(0, FieldValue::People(vec![me()]));
    let harmless = Choice {
        id: "1".into(),
        name: "Harmless".into(),
    };
    let severity = filled(1, FieldValue::Choices(vec![harmless]));
    let finish = |fields| {
        Edit::Status(NewStatus {
            status: status("3"),
            resolution: Some(fixed.clone()),
            fields,
        })
    };
    let reason = || {
        setup.store().changes().unwrap().rejected[0]
            .rejection
            .clone()
    };
    setup
        .store()
        .change("1", finish(vec![reviewer.clone()]))
        .unwrap();
    sync(&mut syncer).await;
    assert_eq!(reason().reason, "Jira needs Severity for this.");
    assert!(reason().is_incomplete);

    setup
        .store()
        .change("1", finish(vec![reviewer.clone(), severity]))
        .unwrap();
    sync(&mut syncer).await;
    let sent = setup.jira().issues[0].clone();
    assert_eq!(sent.status, "3");
    assert_eq!(sent.fields["resolution"]["id"], "7");
    assert_eq!(sent.fields["customfield_7"][0]["accountId"], me().id);
    assert_eq!(sent.fields["customfield_8"]["id"], "1");

    // Someone else is faster, without the reviewer.
    setup.change(|jira| {
        jira.issues[0].status = "1".into();
        jira.issues[0].changed = true;
    });
    sync(&mut syncer).await;
    setup.store().change("1", finish(vec![reviewer])).unwrap();
    setup.change(|jira| {
        jira.issues[0].status = "3".into();
        jira.issues[0].fields = json!({});
        jira.issues[0].changed = true;
    });
    sync(&mut syncer).await;
    assert!(setup.store().changes().unwrap().rejected.is_empty());
    let saved = setup.jira().issues[0].fields.clone();
    assert_eq!(saved["customfield_7"][0]["accountId"], me().id);
}

#[tokio::test]
async fn asks_again_for_a_form_that_an_older_version_has_saved() {
    let (setup, _) = chosen(FakeJira {
        issues: issues(1),
        asks_for_fields: json!({
            "customfield_7": { "name": "Checklist", "required": true },
        }),
        ..Default::default()
    })
    .await;
    let done = |setup: &Setup| setup.details("1").transitions.unwrap().remove(2);
    assert!(done(&setup).needs_input);

    let older = "UPDATE issue_details SET transitions = json_remove(transitions, '$[2].fields')";
    assert_eq!(setup.connection().execute(older, []).unwrap(), 1);
    assert!(done(&setup).has_unknown_form && !done(&setup).needs_input);
    let mut syncer = setup.syncer();
    sync(&mut syncer).await;
    load_all(&mut syncer, None).await;
    assert!(done(&setup).needs_input && !done(&setup).has_unknown_form);
}

#[tokio::test]
async fn an_issue_of_a_project_gets_its_details_when_it_joins_the_sprint() {
    let (setup, mut syncer) = chosen(FakeJira {
        issues: vec![
            FakeIssue {
                sprint: Some(7),
                ..mine(1)
            },
            in_sprint(2, 7),
        ],
        has_sprint_field: true,
        ..Default::default()
    })
    .await;
    let login = syncer.login().unwrap();
    let opened = login.issue("2").await.unwrap();
    load_all(&mut syncer, None).await;
    assert_eq!(setup.details("2").details_from, None);
    opened.save(&mut setup.store()).unwrap();

    // The comments from back then are not enough.
    setup.change(|jira| {
        jira.issues[1].version = 1;
        jira.issues[1].changed = true;
    });
    sync(&mut syncer).await;
    load_all(&mut syncer, Some(&project())).await;
    let details = setup.details("2");
    assert!(details.details_from.unwrap() < details.issue.updated);

    setup.change(|jira| jira.active_sprints = vec![7]);
    sync(&mut syncer).await;

    let details = setup.details("2");
    assert_eq!(details.details_from, Some(details.issue.updated));
}

#[tokio::test]
async fn finds_and_opens_issues_that_are_not_saved() {
    let mut tea = someone_elses(3);
    tea.summary = "Order more tea";
    let elsewhere = FakeIssue {
        project: 11,
        ..someone_elses(2)
    };
    let setup = Setup::with_issues(vec![mine(1), elsewhere, tea]).await;
    let mut syncer = setup.syncer();
    assert!(syncer.login().is_none());
    sync(&mut syncer).await;
    let login = syncer.login().unwrap();

    let found_in = async |query: &str, project_id: Option<&str>| -> Vec<String> {
        let found = login.find(query, project_id).await.unwrap();
        let found = setup.store().show_found(found).unwrap();
        found.into_iter().map(|issue| issue.id).collect()
    };
    let found = async |query: &str| found_in(query, None).await;
    // Text search finds everything, including the direct match for DEMO-2.
    assert_eq!(found("tea").await, ["3", "1", "2"]);
    assert_eq!(found("demo-2").await, ["2", "1", "3"]);
    // Issue 2 is in another project, and only its key finds it.
    assert_eq!(found_in("tea", Some("10")).await, ["3", "1"]);
    assert_eq!(found_in("demo-2", Some("10")).await, ["2", "1", "3"]);

    let link = "https://example.atlassian.net/browse/DEMO-3?focusedCommentId=1";
    let key = lookup::key_of(link, "https://example.atlassian.net").unwrap();
    let loaded = login.issue(&key).await.unwrap();
    let (id, changed) = loaded.save_as_opened(&mut setup.store()).unwrap();
    assert_eq!(id, "3");
    assert!(changed.lists.contains(&ListId::Recent));
    sync(&mut syncer).await;
    assert_eq!(ids(&setup, &ListId::Recent), ["3"]);

    let missing = login.issue("DEMO-99").await.err().unwrap();
    assert_eq!(
        missing.to_string(),
        "DEMO-99 does not exist, or you are not allowed to see it."
    );

    // The same key in another site is another issue.
    let link = "https://pot.atlassian.net/browse/DEMO-3";
    let refused = lookup::key_of(link, "https://example.atlassian.net").unwrap_err();
    assert_eq!(
        refused.to_string(),
        "This link leads to another Jira site, pot.atlassian.net."
    );
    let requests = setup.requests().await;
    assert!(found(link).await.is_empty());
    assert_eq!(setup.requests().await, requests);
}

#[tokio::test]
async fn removing_a_project_stops_its_loading() {
    let (setup, mut syncer) = chosen(FakeJira {
        issues: issues(900),
        boards: vec![(5, "kanban")],
        ..Default::default()
    })
    .await;
    load_first_part(&setup, &mut syncer).await;

    choose(&setup, false);
    sync(&mut syncer).await;
    // Even if it is still on screen.
    load_all(&mut syncer, Some(&project())).await;
    assert_eq!(setup.saved_ids(), ["1"]);
    assert_eq!(state(&setup, &project()), ListState::default());

    // Nothing of the first attempt is left, not even within the same round.
    choose(&setup, true);
    load_first_part(&setup, &mut syncer).await;
    choose(&setup, false);
    choose(&setup, true);
    load_all(&mut syncer, None).await;
    assert_eq!(ids(&setup, &project()).len(), 900);
    assert_eq!(setup.store().projects().unwrap()[0].boards.len(), 1);
}

#[tokio::test]
async fn an_interrupted_project_continues_where_it_stopped() {
    let (setup, mut syncer) = chosen(FakeJira {
        issues: issues(900),
        boards: vec![(5, "scrum")],
        ..Default::default()
    })
    .await;
    load_first_part(&setup, &mut syncer).await;

    setup.change(|jira| jira.failing = Some(("issue/bulkfetch", 429)));
    let error = loop {
        match syncer.load_next(&[]).await {
            Ok(is_busy) => assert!(is_busy),
            Err(error) => break error,
        }
    };
    assert!(matches!(
        error,
        SyncError::Jira(JiraError::RateLimited { .. })
    ));
    setup.change(|jira| jira.failing = None);
    sync(&mut syncer).await;
    // The board on screen comes first.
    assert!(syncer.load_next(&[board(5)]).await.unwrap());
    assert!(state(&setup, &board(5)).is_loading);
    // Requests from the failed batch can still reach Jira after the 429.
    assert_eq!(ids(&setup, &project()).len(), 401);
    load_all(&mut syncer, Some(&board(5))).await;

    assert!(state(&setup, &board(5)).synced.is_some());
    assert_eq!(ids(&setup, &project()).len(), 900);
    // The first part is not loaded again.
    for id in &setup.jira().loaded {
        let id = id.parse::<u64>().unwrap();
        assert!(!(2..=401).contains(&id), "reloaded issue {id}");
    }
}

#[tokio::test]
async fn the_window_hears_about_changes_that_were_saved_before_an_error() {
    let (setup, mut syncer) = chosen(FakeJira {
        issues: issues(3),
        ..Default::default()
    })
    .await;
    load_all(&mut syncer, None).await;

    setup.change(|jira| {
        jira.issues[1].changed = true;
        jira.issues.remove(2);
        jira.failing = Some(("issue/bulkfetch", 429));
    });
    sync(&mut syncer).await;
    loop {
        match syncer.load_next(&[project()]).await {
            Ok(true) => continue,
            Err(SyncError::Jira(JiraError::RateLimited { .. })) => break,
            result => panic!("expected rate limiting, got {result:?}"),
        }
    }

    assert!(syncer.take_changed().issues.contains("3"));
}

#[tokio::test]
async fn labels_that_do_not_load_hold_nothing_up() {
    let setup = Setup::new(FakeJira {
        issues: issues(2),
        failing: Some(("label", 503)),
        ..Default::default()
    })
    .await;
    let mut syncer = setup.syncer();
    sync(&mut syncer).await;
    setup.store().save_labels(&["old".into()]).unwrap();
    assert!(load_all(&mut syncer, None).await.projects);
    choose(&setup, true);
    load_all(&mut syncer, None).await;
    assert_eq!(ids(&setup, &project()).len(), 2);
    assert_eq!(setup.store().labels().unwrap(), ["old"]);

    setup.change(|jira| jira.failing = None);
    sync(&mut syncer).await;
    load_all(&mut syncer, None).await;
    assert_eq!(setup.store().labels().unwrap(), ["tea"]);
}

#[tokio::test]
async fn a_deleted_issue_leaves_the_opened_ones() {
    let setup = Setup::with_issues(vec![mine(1), someone_elses(2), someone_elses(3)]).await;
    let mut syncer = setup.syncer();
    sync(&mut syncer).await;
    for id in ["2", "3"] {
        let opened = syncer.login().unwrap().issue(id).await.unwrap();
        opened.save_as_opened(&mut setup.store()).unwrap();
    }

    // Jira cannot send the other one, which does not mean that it is gone.
    setup.change(|jira| {
        jira.issues.remove(1);
        jira.breaks_at = Some(3);
    });
    let changed = load_all(&mut syncer, None).await;

    assert!(changed.issues.contains("2") && changed.lists.contains(&ListId::Recent));
    assert_eq!(ids(&setup, &ListId::Recent), ["3"]);
    assert_eq!(setup.jira().loaded, ["3", "2", "3"]);
}
