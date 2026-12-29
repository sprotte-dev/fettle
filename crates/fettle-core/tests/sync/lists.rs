//! Projects, boards and single issues from a simulated Jira.

use std::slice;

use fettle_core::{
    change::{Edit, NewStatus},
    issue::Resolution,
    list::{BoardKind, ListId, ListState},
    store::Changed,
    sync::{Syncer, lookup},
};

use crate::{
    fake_jira::{FakeIssue, FakeJira, PROJECT, SAM, Setup, mine, status},
    in_sprint, sync,
};

fn project() -> ListId {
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
async fn chosen(jira: FakeJira) -> (Setup, Syncer) {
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

/// Loads the first 400 of 900 issues, all but one of them new.
async fn load_first_part(setup: &Setup, syncer: &mut Syncer) {
    while ids(setup, &project()).len() < 400 {
        syncer.load_next(&[]).await.unwrap();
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
        restarted.load_next(&[]).await.unwrap();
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
    assert_eq!(
        load_all(&mut syncer, Some(&project())).await,
        Changed::default()
    );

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

    // Between two sprints the board is empty.
    setup.change(|jira| jira.active_sprints.clear());
    sync(&mut syncer).await;
    load_all(&mut syncer, Some(&board(5))).await;
    assert!(ids(&setup, &board(5)).is_empty());
    assert_eq!(state(&setup, &board(5)).error, None);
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
        Edit::Status(NewStatus { status, resolution })
    };
    setup.store().change("1", finish(None)).unwrap();
    sync(&mut syncer).await;
    let rejected = setup.store().changes().unwrap().rejected;
    assert!(rejected[0].rejection.reason.contains("needs a resolution"));
    assert!(rejected[0].rejection.needs_resolution);

    setup.store().change("1", finish(Some(fixed))).unwrap();
    sync(&mut syncer).await;
    assert_eq!(setup.jira().issues[0].status, "3");
    assert_eq!(setup.jira().issues[0].fields["resolution"]["id"], "7");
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
    let setup = Setup::with_issues(vec![mine(1), someone_elses(2), tea]).await;
    let mut syncer = setup.syncer();
    assert!(syncer.login().is_none());
    sync(&mut syncer).await;
    let login = syncer.login().unwrap();

    let found = async |query: &str| -> Vec<String> {
        let found = login.find(query).await.unwrap();
        let found = setup.store().show_found(found).unwrap();
        found.into_iter().map(|issue| issue.id).collect()
    };
    // The simulated search finds everything, so only the order says something.
    assert_eq!(found("tea").await, ["3", "1", "2"]);
    assert_eq!(found("demo-2").await[0], "2");

    let link = "https://example.atlassian.net/browse/DEMO-3?focusedCommentId=1";
    let key = lookup::key_of(link).unwrap();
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
    syncer.load_next(&[]).await.unwrap_err();
    setup.change(|jira| jira.failing = None);
    sync(&mut syncer).await;
    // The board on screen comes first.
    load_all(&mut syncer, Some(&board(5))).await;

    assert_eq!(ids(&setup, &project()).len(), 900);
    // The first part is not loaded again.
    assert!(!setup.jira().loaded.contains(&"2".to_owned()));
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
    while syncer.load_next(&[project()]).await.is_ok() {}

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
    assert!(load_all(&mut syncer, None).await.projects);
    choose(&setup, true);
    load_all(&mut syncer, None).await;
    assert_eq!(ids(&setup, &project()).len(), 2);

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

    setup.change(|jira| _ = jira.issues.remove(1));
    let changed = load_all(&mut syncer, None).await;

    assert!(changed.issues.contains("2") && changed.lists.contains(&ListId::Recent));
    assert_eq!(ids(&setup, &ListId::Recent), ["3"]);
}
