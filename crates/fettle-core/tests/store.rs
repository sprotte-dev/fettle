//! Runs the store against a temporary database.

use std::{collections::HashMap, thread};

use fettle_core::{
    change::{Draft, DraftField, Edit},
    issue::{
        Attachment, Comment, Content, Fields, Issue, IssueDetails, Kind, Link, LinkedIssue, Parent,
        Person, Priority, Project, Status, StatusCategory,
    },
    list::{Board, BoardKind, ListId, ListState},
    store::{Changed, Store, SyncState, Update},
};
use serde_json::json;
use tempfile::TempDir;

fn issue(id: &str, key: &str, summary: &str, updated: &str) -> IssueDetails {
    IssueDetails {
        issue: Issue {
            id: id.into(),
            key: key.into(),
            summary: summary.into(),
            status: status("To Do", StatusCategory::ToDo),
            priority: None,
            fields: Fields::default(),
            is_complete: true,
            assignee: Some(me()),
            updated: updated.parse().unwrap(),
            is_mine: true,
            in_sprint: false,
        },
        details_from: Some(updated.parse().unwrap()),
        description: None,
        transitions: Some(Vec::new()),
        comments: Vec::new(),
        comment_count: 0,
        content: None,
    }
}

fn status(name: &str, category: StatusCategory) -> Status {
    Status {
        id: name.into(),
        name: name.into(),
        category,
    }
}

fn me() -> Person {
    Person {
        id: "me".into(),
        name: "Demo Person".into(),
        picture: None,
    }
}

fn kettle() -> IssueDetails {
    issue(
        "1",
        "DEMO-1",
        "Kettle does not whistle",
        "2026-12-01T10:00:00Z",
    )
}

fn tea() -> IssueDetails {
    issue("2", "DEMO-2", "Order more tea", "2026-12-02T10:00:00Z")
}

fn open(folder: &TempDir) -> Store {
    Store::open(&folder.path().join("new folder/fettle.db")).unwrap()
}

/// The result of a sync that found only these issues, all assigned to the user.
fn update(issues: &[IssueDetails]) -> Update {
    Update {
        issues: issues.to_vec(),
        mine: issues
            .iter()
            .map(|details| details.issue.id.clone())
            .collect(),
        in_sprint: Vec::new(),
        state: SyncState {
            account: "demo".into(),
            site: "https://example.atlassian.net".into(),
            user: me(),
            synced: "2026-12-27T10:00:00Z".parse().unwrap(),
            fully_synced: "2026-12-27T09:00:00Z".parse().unwrap(),
        },
    }
}

#[test]
fn keeps_everything_after_closing_and_sorts_issues_by_last_update() {
    let folder = TempDir::new().unwrap();
    let mut kettle = kettle();
    kettle.issue.priority = Some(Priority {
        id: "2".into(),
        name: "High".into(),
    });
    kettle.issue.assignee = None;
    kettle.issue.is_mine = false;
    kettle.issue.status.category = StatusCategory::InProgress;
    kettle.comment_count = 21;
    kettle.comments.push(Comment {
        id: "7".into(),
        updated: None,
        author: None,
        created: "2026-12-01T10:00:00Z".parse().unwrap(),
        body: json!({ "type": "doc", "content": [] }),
        is_waiting: false,
        is_internal: false,
    });
    kettle.description = Some(json!({ "type": "doc", "content": [] }));
    let update = update(&[kettle.clone(), tea()]);
    open(&folder).apply(&update).unwrap();

    let store = open(&folder);

    assert_eq!(store.issues().unwrap(), [tea().issue, kettle.issue.clone()]);
    assert_eq!(store.issue("1").unwrap(), Some(kettle));
    assert_eq!(store.issue("2").unwrap(), Some(tea()));
    assert_eq!(store.issue("unknown").unwrap(), None);
    assert_eq!(store.sync_state().unwrap(), Some(update.state));
}

#[test]
fn updates_a_known_issue_even_when_its_key_changed() {
    let folder = TempDir::new().unwrap();
    let mut store = open(&folder);
    store.apply(&update(&[kettle()])).unwrap();
    let mut moved = kettle();
    moved.issue.key = "KITCHEN-7".into();
    moved.issue.status = status("Done", StatusCategory::Done);
    moved.description = Some(json!({ "type": "doc", "content": [] }));

    store.apply(&update(std::slice::from_ref(&moved))).unwrap();

    assert_eq!(store.issues().unwrap().len(), 1);
    assert_eq!(store.issue("1").unwrap(), Some(moved));
    assert_eq!(
        store.issue_url("1").unwrap(),
        "https://example.atlassian.net/browse/KITCHEN-7"
    );
}

#[test]
fn reports_only_visible_changes() {
    let folder = TempDir::new().unwrap();
    let mut store = open(&folder);
    let mut same = update(&[kettle(), tea()]);
    assert!(!store.apply(&same).unwrap().is_empty());

    same.state.synced = "2026-12-27T10:01:00Z".parse().unwrap();
    assert!(store.apply(&same).unwrap().is_empty());

    let mut description_changed = kettle();
    description_changed.description = Some(json!({ "type": "doc", "content": [] }));
    assert!(
        !store
            .apply(&update(&[description_changed, tea()]))
            .unwrap()
            .is_empty()
    );

    assert!(!store.apply(&update(&[tea()])).unwrap().is_empty());
}

#[test]
fn an_older_answer_never_replaces_a_newer_one() {
    let folder = TempDir::new().unwrap();
    let mut store = open(&folder);
    let mut newer = kettle();
    newer.issue.summary = "Kettle leaks".into();
    newer.issue.updated = "2026-12-05T10:00:00Z".parse().unwrap();
    newer.details_from = Some(newer.issue.updated);
    store.apply(&update(&[newer.clone()])).unwrap();

    let changed = store.save_issues(&[kettle()]).unwrap();

    assert!(changed.is_empty());
    assert_eq!(store.issue("1").unwrap(), Some(newer));
}

#[test]
fn names_the_changed_issues_and_every_list_that_shows_them() {
    let folder = TempDir::new().unwrap();
    let mut store = open(&folder);
    store.apply(&update(&[kettle(), tea()])).unwrap();
    let project = ListId::Project("1".into());
    store.save_list(&project, &strings(&["2"])).unwrap();
    let changed = |ids: &[&str], lists: &[&ListId]| Changed {
        issues: strings(ids).into_iter().collect(),
        lists: lists.iter().map(|list| (*list).clone()).collect(),
        projects: false,
    };

    let mut stronger = tea();
    stronger.issue.summary = "Order stronger tea".into();
    assert_eq!(
        store.save_issues(&[kettle(), stronger]).unwrap(),
        changed(&["2"], &[&ListId::Mine, &project])
    );

    let mut state = ListState {
        synced: Some("2026-12-27T10:00:00Z".parse().unwrap()),
        ..Default::default()
    };
    let loaded = store.save_list_state(&project, &state).unwrap();
    assert_eq!(loaded, changed(&[], &[&project]));
    state.synced = Some("2026-12-27T10:01:00Z".parse().unwrap());
    assert!(store.save_list_state(&project, &state).unwrap().is_empty());

    // The kettle disappears completely, the tea is still part of the project.
    assert_eq!(
        store.apply(&update(&[])).unwrap(),
        changed(&["1"], &[&ListId::Mine])
    );
}

fn ids(store: &Store, list: ListId) -> Vec<String> {
    let issues = store.list(&list).unwrap().issues;
    issues.into_iter().map(|issue| issue.id).collect()
}

fn strings(ids: &[&str]) -> Vec<String> {
    ids.iter().map(|id| (*id).to_owned()).collect()
}

fn someone_elses(mut details: IssueDetails) -> IssueDetails {
    details.issue.assignee = None;
    details
}

#[test]
fn an_issue_stays_as_long_as_something_needs_it() {
    let folder = TempDir::new().unwrap();
    let mut store = open(&folder);
    store.apply(&update(&[kettle()])).unwrap();
    store.save_issues(&[someone_elses(tea())]).unwrap();
    let (project, board) = (ListId::Project("1".into()), ListId::Board("1".into()));
    store.save_list(&project, &strings(&["1", "2"])).unwrap();
    store.save_list(&board, &strings(&["1", "2"])).unwrap();

    // The order of a board is that of Jira, the others sort by time.
    assert_eq!(ids(&store, project.clone()), ["2", "1"]);
    assert_eq!(ids(&store, board.clone()), ["1", "2"]);
    assert_eq!(ids(&store, ListId::Mine), ["1"]);

    // A sync of the user's issues leaves the other lists alone.
    store.apply(&update(&[])).unwrap();
    assert_eq!(ids(&store, ListId::Mine), Vec::<String>::new());
    assert_eq!(ids(&store, project.clone()), ["2", "1"]);

    store.save_list(&project, &[]).unwrap();
    assert!(store.issue("2").unwrap().is_some());
    let draft = Draft {
        text: "Green or".into(),
        document: None,
        audience: None,
        before: None,
    };
    store
        .save_draft("2", DraftField::Comment, Some(&draft))
        .unwrap();
    store.save_list(&board, &[]).unwrap();
    assert!(store.issue("1").unwrap().is_none());
    assert_eq!(store.draft("2", DraftField::Comment).unwrap(), Some(draft));

    store.save_draft("2", DraftField::Comment, None).unwrap();
    store.save_list(&board, &[]).unwrap();
    assert!(store.issue("2").unwrap().is_none());
}

#[test]
fn an_issue_assigned_offline_joins_the_users_list() {
    let folder = TempDir::new().unwrap();
    let mut store = open(&folder);
    store.apply(&update(&[kettle()])).unwrap();
    store.save_issues(&[someone_elses(tea())]).unwrap();

    store.change("2", Edit::Assignee(Some(me()))).unwrap();
    store.change("1", Edit::Assignee(None)).unwrap();

    assert_eq!(ids(&store, ListId::Mine), ["2"]);
}

#[test]
fn an_issue_without_details_keeps_the_saved_ones() {
    let folder = TempDir::new().unwrap();
    let mut store = open(&folder);
    let mut full = kettle();
    full.description = Some(json!({ "type": "doc", "content": [] }));
    full.comment_count = 21;
    store.apply(&update(&[full.clone()])).unwrap();

    let mut light = kettle();
    light.issue.summary = "Kettle leaks".into();
    light.issue.updated = "2026-12-05T10:00:00Z".parse().unwrap();
    light.details_from = None;
    light.transitions = None;
    store.save_issues(&[light.clone()]).unwrap();

    // The time still belongs to the old version, so the details count as outdated.
    let expected = IssueDetails {
        issue: light.issue,
        ..full
    };
    assert_eq!(store.issue("1").unwrap(), Some(expected));
}

#[test]
fn another_account_starts_empty_but_keeps_what_the_user_made() {
    let folder = TempDir::new().unwrap();
    let mut store = open(&folder);
    store.apply(&update(&[kettle()])).unwrap();
    let project = Project {
        id: "1".into(),
        key: "DEMO".into(),
        name: "Demo".into(),
    };
    store.save_projects(std::slice::from_ref(&project)).unwrap();
    store.choose_project("1", true).unwrap();
    let board = Board {
        id: "1".into(),
        name: "Demo board".into(),
        project_id: "1".into(),
        kind: BoardKind::Kanban,
        columns: None,
        sprints: Vec::new(),
    };
    store.save_board(&board).unwrap();
    store
        .change("1", Edit::Summary("Kettle leaks".into()))
        .unwrap();

    let pictured = Person {
        picture: Some("https://pictures.example/me".into()),
        ..me()
    };
    assert!(store.save_pictures("work", [&pictured]).is_err());
    let account = store.sync_state().unwrap().unwrap().account;
    store.save_pictures(&account, [&pictured]).unwrap();
    assert!(store.picture("me").unwrap().is_some());

    // The other site has a different issue with the same ID.
    let mut other = update(&[issue(
        "1",
        "WORK-1",
        "Something else",
        "2026-12-03T10:00:00Z",
    )]);
    other.state.account = "work".into();
    store.apply(&other).unwrap();
    let issues = store.list(&ListId::Mine).unwrap().issues;
    assert_eq!(issues[0].summary, "Something else");
    assert!(store.projects().unwrap().is_empty());
    assert_eq!(store.board("1").unwrap(), None);
    assert_eq!(store.picture("me").unwrap(), None);

    store.apply(&update(&[kettle()])).unwrap();
    let issues = store.list(&ListId::Mine).unwrap().issues;
    assert_eq!(issues[0].summary, "Kettle leaks");
    let projects = store.projects().unwrap();
    assert_eq!(
        (&projects[0].project, projects[0].is_chosen),
        (&project, true)
    );
}

#[test]
fn the_board_of_a_project_goes_from_open_to_done() {
    let folder = TempDir::new().unwrap();
    let mut store = open(&folder);
    store.apply(&update(&[])).unwrap();
    let project = Project {
        id: "1".into(),
        key: "DEMO".into(),
        name: "Demo".into(),
    };
    store.save_projects(&[project]).unwrap();
    store.choose_project("1", true).unwrap();
    let status = |id: &str, name, category| Status {
        id: id.into(),
        ..status(name, category)
    };
    let statuses = [
        status("5", "Done", StatusCategory::Done),
        status("10060", "In review", StatusCategory::InProgress),
        status("3", "In progress", StatusCategory::InProgress),
        status("10059", "To do", StatusCategory::ToDo),
        // Another type of issue has its own.
        status("10072", "To do", StatusCategory::ToDo),
        status("3", "In progress", StatusCategory::InProgress),
    ];
    store.save_statuses("1", &statuses).unwrap();

    let board = store.project_board("1").unwrap().unwrap();

    let columns = board.columns.unwrap();
    let columns: Vec<_> = columns
        .iter()
        .map(|column| (&column.name[..], column.status_ids.join(" ")))
        .collect();
    let expected = [
        ("To do", "10059 10072"),
        ("In progress", "3"),
        ("In review", "10060"),
        ("Done", "5"),
    ];
    assert_eq!(columns, expected.map(|(name, ids)| (name, ids.to_owned())));
}

#[test]
fn a_status_set_offline_has_a_column_on_the_board_of_its_project() {
    let folder = TempDir::new().unwrap();
    let mut store = open(&folder);
    store.apply(&update(&[kettle()])).unwrap();
    let project = Project {
        id: "1".into(),
        key: "DEMO".into(),
        name: "Demo".into(),
    };
    store.save_projects(&[project]).unwrap();
    store.choose_project("1", true).unwrap();
    let list = ListId::Project("1".into());
    store.save_list(&list, &strings(&["1"])).unwrap();
    let done = Status {
        id: "99".into(),
        ..status("Done", StatusCategory::Done)
    };
    store.change("1", Edit::Status(done.into())).unwrap();

    let columns = store.project_board("1").unwrap().unwrap().columns.unwrap();

    let ids: Vec<_> = columns.iter().map(|column| &column.status_ids[0]).collect();
    assert_eq!(ids, [&kettle().issue.status.id, "99"]);
}

#[test]
fn an_opened_issue_stays_until_fifty_others_were_opened() {
    let folder = TempDir::new().unwrap();
    let mut store = open(&folder);
    store.apply(&update(&[kettle(), tea()])).unwrap();
    store.keep_issue("1").unwrap();
    store.keep_issue("2").unwrap();
    store.keep_issue("1").unwrap();
    store.apply(&update(&[])).unwrap();
    assert_eq!(ids(&store, ListId::Recent), ["1", "2"]);

    for id in 100..149 {
        store.keep_issue(&id.to_string()).unwrap();
    }
    store.apply(&update(&[])).unwrap();
    assert_eq!(ids(&store, ListId::Recent), ["1"]);
}

#[test]
fn the_search_knows_unsent_summaries() {
    let folder = TempDir::new().unwrap();
    let mut store = open(&folder);
    store.apply(&update(&[kettle(), tea()])).unwrap();
    store
        .change("1", Edit::Summary("Order a new kettle".into()))
        .unwrap();
    let found = |query: &str| -> Vec<String> {
        let issues = store.search(query).unwrap();
        issues.into_iter().map(|issue| issue.key).collect()
    };

    assert_eq!(found("order"), ["DEMO-2", "DEMO-1"]);
    assert_eq!(found("demo-1 kettle"), ["DEMO-1"]);
    assert!(found("whistle").is_empty());
    assert_eq!(store.id_of_key("DEMO-2").unwrap(), Some("2".into()));
}

#[test]
fn a_parent_comes_from_the_same_project_and_is_no_subtask_or_child() {
    let folder = TempDir::new().unwrap();
    let mut store = open(&folder);
    let named = |id: &str, key: &str| issue(id, key, "Open the tea room", "2026-12-01T10:00:00Z");
    let mut subtask = named("4", "DEMO-4");
    subtask.issue.fields.kind = Some(Kind {
        id: "10".into(),
        name: "Subtask".into(),
        is_subtask: true,
    });
    let mut child = named("5", "DEMO-5");
    child.issue.fields.parent = Some(Parent {
        id: "1".into(),
        key: "DEMO-1".into(),
        summary: "Kettle does not whistle".into(),
    });
    let elsewhere = named("6", "SHOP-6");
    store
        .apply(&update(&[kettle(), tea(), subtask, child, elsewhere]))
        .unwrap();
    store
        .change("2", Edit::Summary("Order the tea room sign".into()))
        .unwrap();
    let found = |query: &str| -> Vec<String> {
        let issues = store.possible_parents("1", query).unwrap();
        issues.into_iter().map(|issue| issue.key).collect()
    };

    assert_eq!(found(""), ["DEMO-2"]);
    assert_eq!(found("room sign"), ["DEMO-2"]);
    assert!(found("more").is_empty());
}

#[test]
fn the_sync_and_the_window_can_save_at_the_same_time() {
    let folder = TempDir::new().unwrap();
    open(&folder).apply(&update(&[kettle(), tea()])).unwrap();

    thread::scope(|scope| {
        for _ in 0..2 {
            scope.spawn(|| {
                let mut store = open(&folder);
                for _ in 0..100 {
                    store.keep_issue("1").unwrap();
                    store.keep_issue("2").unwrap();
                    store.save_issues(&[kettle(), tea()]).unwrap();
                }
            });
        }
    });
}

fn attachment(id: &str) -> Attachment {
    Attachment {
        id: id.into(),
        name: "kettle.png".into(),
        size: 3,
        author: None,
        created: "2026-12-01T10:00:00Z".parse().unwrap(),
        is_image: true,
        media_id: None,
    }
}

#[test]
fn keeps_how_texts_refer_to_attachments() {
    let folder = TempDir::new().unwrap();
    let mut store = open(&folder);
    store.apply(&update(&[kettle()])).unwrap();
    let mut kettle = kettle();
    kettle.content = Some(Content {
        attachments: vec![attachment("7"), attachment("8")],
        ..Default::default()
    });
    store.save_issues(&[kettle.clone()]).unwrap();

    let media_ids = HashMap::from([("7".to_owned(), "media-7".to_owned())]);
    let changed = store.save_media_ids("demo", "1", &media_ids).unwrap();
    assert!(changed.issues.contains("1"));
    // Jira never sends them.
    assert!(store.save_issues(&[kettle]).unwrap().is_empty());

    let (_, attachments) = store.attachments("1").unwrap();
    let known: Vec<_> = attachments.iter().map(|a| a.media_id.as_deref()).collect();
    assert_eq!(known, [Some("media-7"), None]);
    assert!(store.save_media_ids("other", "1", &media_ids).is_err());
}

#[test]
fn shows_linked_issues_as_they_are_in_the_lists() {
    let other = |id: &str| LinkedIssue {
        id: id.into(),
        key: format!("OLD-{id}"),
        summary: "Old summary".into(),
        status: status("To Do", StatusCategory::ToDo),
    };
    let mut kettle = kettle();
    kettle.content = Some(Content {
        links: vec![Link {
            id: "5".into(),
            relation: "blocks".into(),
            issue: other("2"),
        }],
        subtasks: vec![other("2"), other("3")],
        ..Default::default()
    });
    let folder = TempDir::new().unwrap();
    let mut store = open(&folder);
    store.apply(&update(&[kettle, tea()])).unwrap();
    let done = status("Done", StatusCategory::Done);
    store
        .change("2", Edit::Status(done.clone().into()))
        .unwrap();

    let content = store.issue("1").unwrap().unwrap().content.unwrap();

    for shown in [&content.links[0].issue, &content.subtasks[0]] {
        assert_eq!((shown.key.as_str(), &shown.status), ("DEMO-2", &done));
        assert_eq!(shown.summary, "Order more tea");
    }
    assert_eq!(content.subtasks[1], other("3"));
}
