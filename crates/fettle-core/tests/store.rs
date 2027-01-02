//! Runs the store against a temporary database.

use std::{
    collections::{BTreeSet, HashMap},
    panic::{AssertUnwindSafe, catch_unwind},
    sync::Barrier,
    thread,
};

use fettle_core::{
    change::{Draft, DraftField, Edit, NewStatus},
    fields::{Field, FieldType, FieldValue, Form, FormField},
    issue::{
        Attachment, Comment, Content, Fields, Issue, IssueDetails, Kind, Link, LinkedIssue,
        OwnComments, Parent, Person, Priority, Project, Status, StatusCategory,
    },
    list::{Board, BoardKind, Column, ListId, ListState},
    store::{Changed, Store, StoreError, SyncState, Update},
};
use rusqlite::Connection;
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
            is_flagged: false,
            impediment: None,
        },
        details_from: Some(updated.parse().unwrap()),
        description: None,
        transitions: Some(Vec::new()),
        resolution: None,
        comments: Vec::new(),
        comment_count: 0,
        content: None,
        tabs: None,
        own_comments: OwnComments {
            user_id: "me".into(),
            ..OwnComments::default()
        },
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
        parent_id: Some("6".into()),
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
    let only_kettle = BTreeSet::from(["1".to_owned()]);
    let changed = store.apply(&update(&[description_changed, tea()])).unwrap();
    assert_eq!(changed.issues, only_kettle);

    let removed = store.apply(&update(&[tea()])).unwrap();
    assert_eq!(removed.issues, only_kettle);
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
fn late_search_results_cannot_use_another_accounts_pictures_or_edits() {
    let folder = TempDir::new().unwrap();
    let mut store = open(&folder);
    store.apply(&update(&[kettle()])).unwrap();
    let mut found = kettle().issue;
    found.assignee.as_mut().unwrap().picture = Some("old".into());
    let mut other = update(&[kettle()]);
    other.state.account = "work".into();
    store.apply(&other).unwrap();
    store.change("1", Edit::Summary("Work".into())).unwrap();

    assert!(matches!(
        store.show_found_for("demo", vec![found]),
        Err(StoreError::OtherAccount)
    ));
    assert_eq!(store.picture("me").unwrap(), None);
    assert!(matches!(
        store.show_found_for("demo", vec![kettle().issue]),
        Err(StoreError::OtherAccount)
    ));
    let shown = store.show_found_for("work", vec![kettle().issue]).unwrap();
    assert_eq!(shown[0].summary, "Work");
}

#[test]
fn pictures_follow_the_issue_version_including_equal_updates() {
    let folder = TempDir::new().unwrap();
    let mut store = open(&folder);
    let pictured = |date: &str, address: &str| {
        let mut details = issue("1", "DEMO-1", "Kettle", date);
        details.issue.assignee.as_mut().unwrap().picture = Some(address.into());
        details.comments.push(Comment {
            id: "7".into(),
            parent_id: None,
            author: Some(Person {
                id: "sam".into(),
                name: "Sam".into(),
                picture: Some(address.into()),
            }),
            created: details.issue.updated,
            updated: None,
            body: json!({}),
            is_waiting: false,
            is_internal: false,
        });
        details.comment_count = 1;
        details
    };
    let latest = "2026-12-05T10:00:00Z";
    store.apply(&update(&[pictured(latest, "new")])).unwrap();
    let old = pictured("2026-12-01T10:00:00Z", "old");
    assert!(store.save_issues(&[old]).unwrap().is_empty());
    for id in ["me", "sam"] {
        assert_eq!(store.picture(id).unwrap().unwrap(), "new");
    }
    store.save_issues(&[pictured(latest, "updated")]).unwrap();
    for id in ["me", "sam"] {
        assert_eq!(store.picture(id).unwrap().unwrap(), "updated");
    }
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
    assert_eq!(store.list(&project).unwrap().state, state);
    assert_eq!(ids(&store, project), ["2"]);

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
        status: None,
        base: None,
        before: None,
    };
    store
        .save_draft("2", DraftField::Comment, Some(&draft))
        .unwrap();
    store.save_list(&board, &[]).unwrap();
    assert!(store.issue("1").unwrap().is_none());
    assert!(store.issue("2").unwrap().is_some());
    assert_eq!(
        store.draft_of("work", "2", &DraftField::Comment).unwrap(),
        None
    );
    assert_eq!(
        store.draft("2", DraftField::Comment).unwrap(),
        Some(draft.clone())
    );

    let notes = DraftField::Field("customfield_1".into());
    store.save_draft("2", notes.clone(), Some(&draft)).unwrap();
    let mut unfinished = store
        .unfinished_fields(&store.sync_state().unwrap().unwrap().account, "2")
        .unwrap();
    unfinished.sort_by_key(|field| *field == notes);
    assert_eq!(unfinished, [DraftField::Comment, notes.clone()]);
    store.save_draft("2", notes, None).unwrap();

    let form = DraftField::Field("status:3".into());
    let status = json!({ "id": "3", "name": "Done", "category": "done",
        "resolution": { "id": "10", "name": "Fixed" } });
    let status: NewStatus = serde_json::from_value(status).unwrap();
    let filled = Draft {
        text: String::new(),
        base: Some(status.fields.clone()),
        status: Some(status),
        ..draft.clone()
    };
    store.save_draft("2", form.clone(), Some(&filled)).unwrap();
    assert_eq!(store.draft("2", form.clone()).unwrap(), Some(filled));
    store.save_draft("2", form, None).unwrap();

    store.save_draft("2", DraftField::Comment, None).unwrap();
    store.save_list(&board, &[]).unwrap();
    assert!(store.issue("2").unwrap().is_none());
}

#[test]
fn missing_labels_and_priorities_are_empty_but_creation_choices_are_unloaded() {
    let folder = TempDir::new().unwrap();
    let store = open(&folder);
    assert!(store.labels().unwrap().is_empty());
    assert!(store.priorities().unwrap().is_empty());
    assert_eq!(store.create_types("10").unwrap(), None);
    assert_eq!(store.create_form("10", "1").unwrap(), None);

    let high = Priority {
        id: "2".into(),
        name: "High".into(),
    };
    store.save_labels(&["tea".into()]).unwrap();
    store.save_priorities(std::slice::from_ref(&high)).unwrap();
    assert_eq!(store.labels().unwrap(), ["tea"]);
    assert_eq!(store.priorities().unwrap(), [high]);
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
fn changes_to_an_issue_assigned_offline_refresh_mine_for_that_account() {
    let folder = TempDir::new().unwrap();
    let mut store = open(&folder);
    let mut sync = update(&[someone_elses(tea())]);
    sync.mine.clear();
    sync.in_sprint.push("2".into());
    store.apply(&sync).unwrap();
    store.change("2", Edit::Assignee(Some(me()))).unwrap();

    sync.issues[0].issue.summary = "More green tea".into();
    let changed = store.save_issues(&sync.issues).unwrap();
    assert!(changed.lists.contains(&ListId::Mine));
    sync.issues[0].issue.summary = "More black tea".into();
    assert!(store.apply(&sync).unwrap().lists.contains(&ListId::Mine));

    sync.state.account = "work".into();
    store.apply(&sync).unwrap();
    sync.issues[0].issue.summary = "More tea".into();
    assert!(!store.apply(&sync).unwrap().lists.contains(&ListId::Mine));
}

#[test]
fn a_remote_assignment_refreshes_mine_while_a_comment_is_waiting() {
    let folder = TempDir::new().unwrap();
    let mut store = open(&folder);
    store.apply(&update(&[])).unwrap();
    store.save_issues(&[someone_elses(tea())]).unwrap();
    let project = ListId::Project("1".into());
    store.save_list(&project, &strings(&["2"])).unwrap();
    store.change("2", Edit::Comment("On it".into())).unwrap();
    assert!(ids(&store, ListId::Mine).is_empty());

    let changed = store.save_issues(&[tea()]).unwrap();
    assert_eq!(ids(&store, ListId::Mine), ["2"]);
    assert_eq!(changed.lists, BTreeSet::from([ListId::Mine, project]));

    let changed = store.save_issues(&[someone_elses(tea())]).unwrap();
    assert!(ids(&store, ListId::Mine).is_empty());
    assert!(changed.lists.contains(&ListId::Mine));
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

fn choose_demo_project(store: &mut Store) -> Project {
    let project = Project {
        id: "1".into(),
        key: "DEMO".into(),
        name: "Demo".into(),
    };
    store.save_projects(std::slice::from_ref(&project)).unwrap();
    store.choose_project(&project.id, true).unwrap();
    project
}

#[test]
fn stale_window_cannot_queue_a_comment_on_the_other_sites_issue() {
    let folder = TempDir::new().unwrap();
    let mut window = open(&folder);
    window.apply(&update(&[kettle()])).unwrap();
    let mut other = update(&[issue("1", "BREW-1", "Other kettle", "2026-12-03T10:00:00Z")]);
    other.state.account = "work".into();
    open(&folder).apply(&other).unwrap();

    let comment = Edit::Comment("Private to demo".into());
    assert!(
        window
            .change_for("demo", "1", comment.clone(), None)
            .is_err()
    );
    assert_eq!(window.changes().unwrap().waiting, 0);
    window.change_for("work", "1", comment, None).unwrap();
    assert_eq!(window.changes().unwrap().waiting, 1);
}

/// What a sync finds after another process has switched to the account "work".
fn other_account() -> Update {
    let mut other = update(&[issue("1", "WORK-1", "Secret", "2026-12-03T10:00:00Z")]);
    other.state.account = "work".into();
    other
}

/// Everything in the database.
fn all_rows(folder: &TempDir) -> Vec<String> {
    let db = Connection::open(folder.path().join("new folder/fettle.db")).unwrap();
    let tables: Vec<String> = db
        .prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name")
        .unwrap()
        .query_map([], |row| row.get(0))
        .unwrap()
        .collect::<Result<_, _>>()
        .unwrap();
    let mut all = Vec::new();
    for table in tables {
        let mut query = db.prepare(&format!("SELECT * FROM {table}")).unwrap();
        let count = query.column_count();
        let mut rows = query.query([]).unwrap();
        while let Some(row) = rows.next().unwrap() {
            let values: Vec<_> = (0..count).map(|i| row.get_ref(i).unwrap()).collect();
            all.push(format!("{table}: {values:?}"));
        }
    }
    all
}

#[test]
fn whoever_names_another_account_changes_nothing() {
    let folder = TempDir::new().unwrap();
    let mut store = open(&folder);
    store.apply(&update(&[kettle()])).unwrap();
    choose_demo_project(&mut store);
    store.change("1", Edit::Summary("Leaks".into())).unwrap();
    let (view, _) = store.save_view(None, "Mine", &json!({})).unwrap();
    let db = Connection::open(folder.path().join("new folder/fettle.db")).unwrap();
    let reject = || {
        let rejection = json!({ "reason": "No", "isConflict": false }).to_string();
        db.execute("UPDATE changes SET rejection = ?1", [rejection])
            .unwrap();
    };
    reject();
    // Sending a change again gives it a new number.
    let rejected = |store: &Store| Ok::<_, StoreError>(store.changes()?.rejected[0].id);

    type Write = Box<dyn Fn(&mut Store) -> Result<(), StoreError>>;
    let writes: [(&str, Write); 8] = [
        (
            "change",
            Box::new(|store| store.change("1", Edit::Comment("Hot".into()))),
        ),
        (
            "retry",
            Box::new(move |store| store.retry_change(rejected(store)?)),
        ),
        (
            "retry several",
            Box::new(move |store| store.retry_changes(&[rejected(store)?])),
        ),
        (
            "discard",
            Box::new(move |store| store.discard_change(rejected(store)?)),
        ),
        (
            "save a new filter",
            Box::new(|store| store.save_view(None, "New", &json!({})).map(drop)),
        ),
        (
            "save a filter",
            Box::new(move |store| store.save_view(Some(view), "Other", &json!({})).map(drop)),
        ),
        (
            "delete a filter",
            Box::new(move |store| store.delete_view(view).map(drop)),
        ),
        (
            "choose a project",
            Box::new(|store| store.choose_project("1", false).map(drop)),
        ),
    ];
    let before = all_rows(&folder);
    for (name, write) in &writes {
        let result = store.write_for("work", |store| write(store));
        assert!(matches!(result, Err(StoreError::OtherAccount)), "{name}");
        assert_eq!(all_rows(&folder), before, "{name}");
    }
    for (name, write) in &writes {
        // Otherwise, the first ones would leave nothing for the others.
        reject();
        let before = all_rows(&folder);
        store.write_for("demo", |store| write(store)).unwrap();
        assert_ne!(all_rows(&folder), before, "{name}");
    }
}

#[test]
fn nobody_reads_another_account_after_a_switch_by_another_process() {
    let folder = TempDir::new().unwrap();
    let mut window = open(&folder);
    window.apply(&update(&[kettle()])).unwrap();
    let summary = |store: &Store| Ok(store.issue_row("1")?.unwrap().summary);

    // In the middle of a command, everything is still from before the switch.
    let read = window.read_for("demo", |store| {
        open(&folder).apply(&other_account()).unwrap();
        summary(store)
    });
    assert_eq!(read.unwrap(), kettle().issue.summary);

    let late = window.read_for("demo", summary);
    assert!(matches!(late, Err(StoreError::OtherAccount)));
    let late = window.write_for("demo", |store| summary(store));
    assert!(matches!(late, Err(StoreError::OtherAccount)));
    assert_eq!(window.read_for("work", summary).unwrap(), "Secret");
}

#[test]
fn before_the_first_login_there_is_an_account_without_a_name() {
    let folder = TempDir::new().unwrap();
    let mut store = open(&folder);
    assert!(
        store
            .read_for("", |store| store.projects())
            .unwrap()
            .is_empty()
    );
    let named = store.read_for("demo", |store| store.projects());
    assert!(matches!(named, Err(StoreError::NoAccount)));
    store.apply(&update(&[kettle()])).unwrap();
    let unnamed = store.read_for("", |store| store.projects());
    assert!(matches!(unnamed, Err(StoreError::OtherAccount)));
}

#[test]
fn a_query_that_fails_halfway_leaves_nothing_behind() {
    let folder = TempDir::new().unwrap();
    let mut store = open(&folder);
    store.apply(&update(&[kettle()])).unwrap();
    let comment = |store: &mut Store| store.change("1", Edit::Comment("Hot".into()));

    let failed = store.write_for("demo", |store| {
        comment(store)?;
        store.change("unknown", Edit::Comment("Hot".into()))
    });
    assert!(failed.is_err());
    let panicked = catch_unwind(AssertUnwindSafe(|| {
        store.write_for("demo", |store| -> Result<(), _> {
            comment(store)?;
            panic!("a query fails")
        })
    }));
    assert!(panicked.is_err());
    assert_eq!(store.changes().unwrap().waiting, 0);

    store.write_for("demo", comment).unwrap();
    assert_eq!(open(&folder).changes().unwrap().waiting, 1);
}

#[test]
fn a_draft_saved_after_a_switch_is_there_when_its_account_returns() {
    let folder = TempDir::new().unwrap();
    let mut store = open(&folder);
    store.apply(&update(&[kettle()])).unwrap();
    open(&folder).apply(&other_account()).unwrap();

    let draft = Draft {
        text: "Typed in the last second".into(),
        document: None,
        audience: None,
        status: None,
        base: None,
        before: None,
    };
    let field = DraftField::Comment;
    store
        .save_draft_of("demo", "1", &field, Some(&draft))
        .unwrap();
    assert_eq!(store.draft_of("work", "1", &field).unwrap(), None);
    store.apply(&update(&[kettle()])).unwrap();
    assert_eq!(store.draft_of("demo", "1", &field).unwrap(), Some(draft));
}

#[test]
fn another_account_starts_empty_but_keeps_what_the_user_made() {
    let folder = TempDir::new().unwrap();
    let mut store = open(&folder);
    store.apply(&update(&[kettle()])).unwrap();
    let project = choose_demo_project(&mut store);
    let board = Board {
        id: "1".into(),
        name: "Demo board".into(),
        project_id: "1".into(),
        kind: BoardKind::Kanban,
        columns: None,
        sprints: Vec::new(),
        swimlanes: None,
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
    choose_demo_project(&mut store);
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
fn statuses_follow_the_columns_of_the_boards_and_then_their_age() {
    let folder = TempDir::new().unwrap();
    let mut store = open(&folder);
    let mut waiting = kettle();
    waiting.issue.status = Status {
        id: "9".into(),
        ..status("Waiting", StatusCategory::InProgress)
    };
    store.apply(&update(&[waiting])).unwrap();
    choose_demo_project(&mut store);
    let status = |id: &str, name, category| Status {
        id: id.into(),
        ..status(name, category)
    };
    let statuses = [
        status("1", "Code review", StatusCategory::InProgress),
        status("2", "To do", StatusCategory::ToDo),
        status("3", "In progress", StatusCategory::InProgress),
        // Younger than "In progress", so it comes right after it.
        status("4", "Rework", StatusCategory::InProgress),
        status("5", "Done", StatusCategory::Done),
        status("6", "Backlog", StatusCategory::InProgress),
        // Another type of issue has its own.
        status("7", "In progress", StatusCategory::InProgress),
        status("8", "Triage", StatusCategory::ToDo),
    ];
    store.save_statuses("1", &statuses).unwrap();
    let names = |store: &Store| -> Vec<String> {
        let statuses = store.statuses().unwrap().into_iter();
        statuses.map(|status| status.name).collect()
    };
    assert_eq!(
        names(&store).join(", "),
        "Backlog, To do, Triage, Code review, In progress, Rework, Waiting, Done"
    );

    let column = |name: &str, ids: &[&str]| Column {
        name: name.into(),
        status_ids: strings(ids),
    };
    let columns = [
        column("New", &["8"]),
        column("Next", &["2"]),
        // A board can name statuses that Fettle has never seen.
        column("Doing", &["7", "99"]),
        column("Check", &["1"]),
        column("Finished", &["5"]),
    ];
    store
        .save_board(&Board {
            id: "1".into(),
            name: "Tea".into(),
            project_id: "1".into(),
            kind: BoardKind::Kanban,
            columns: Some(columns.into()),
            sprints: Vec::new(),
            swimlanes: None,
        })
        .unwrap();

    assert_eq!(
        names(&store).join(", "),
        "Backlog, Triage, To do, In progress, Rework, Waiting, Code review, Done"
    );
    assert_eq!(store.statuses().unwrap()[3].ids, ["3", "7"]);
}

#[test]
fn a_status_set_offline_has_a_column_on_the_board_of_its_project() {
    let folder = TempDir::new().unwrap();
    let mut store = open(&folder);
    store.apply(&update(&[kettle()])).unwrap();
    choose_demo_project(&mut store);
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
    let added = store.keep_issue("2").unwrap();
    assert!(added.lists.contains(&ListId::Recent));
    assert!(store.keep_issue("1").unwrap().is_empty());
    store.apply(&update(&[])).unwrap();
    assert_eq!(ids(&store, ListId::Recent), ["1", "2"]);

    for id in 100..149 {
        store.keep_issue(&id.to_string()).unwrap();
    }
    store.apply(&update(&[])).unwrap();
    assert_eq!(ids(&store, ListId::Recent), ["1"]);
    assert!(store.issue("2").unwrap().is_none());
}

#[test]
fn an_issue_in_a_tab_stays_until_the_tab_closes() {
    let folder = TempDir::new().unwrap();
    let mut store = open(&folder);
    store.apply(&update(&[kettle()])).unwrap();
    let changed = store.save_issues_in_tabs("demo", &["1".into()]).unwrap();
    assert!(changed.lists.contains(&ListId::Recent));
    for id in 200..260 {
        store.keep_issue(&id.to_string()).unwrap();
    }
    store.apply(&update(&[])).unwrap();
    assert_eq!(ids(&store, ListId::Recent), ["1"]);

    store.save_issues_in_tabs("demo", &[]).unwrap();
    store.keep_issue("300").unwrap();
    store.apply(&update(&[])).unwrap();
    assert!(store.issue("1").unwrap().is_none());
}

#[test]
fn the_search_and_a_single_row_know_unsent_summaries() {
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

    let row = store.issue_row("1").unwrap().unwrap();
    assert_eq!(row.summary, "Order a new kettle");
    assert!(store.issue_row("100").unwrap().is_none());
}

#[test]
fn offline_parent_changes_apply_before_the_parent_limit() {
    let folder = TempDir::new().unwrap();
    let mut store = open(&folder);
    let parent = Parent {
        id: "1".into(),
        key: "DEMO-1".into(),
        summary: kettle().issue.summary,
    };
    let mut issues = vec![kettle(), tea()];
    for id in 100..200 {
        issues.push(issue(
            &id.to_string(),
            &format!("DEMO-{id}"),
            "Tea",
            "2026-12-01T10:00:00Z",
        ));
    }
    issues.last_mut().unwrap().issue.fields.parent = Some(parent.clone());
    store.apply(&update(&issues)).unwrap();
    store.change("2", Edit::Parent(Some(parent))).unwrap();
    store.change("199", Edit::Parent(None)).unwrap();

    let found = store.possible_parents("1", "").unwrap();
    assert_eq!(found.len(), 100);
    assert!(!found.iter().any(|issue| issue.id == "2"));
    assert_eq!(found.last().unwrap().id, "199");
    assert_eq!(found.last().unwrap().fields.parent, None);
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

    let leaking = issue("1", "DEMO-1", "Kettle leaks", "2026-12-03T10:00:00Z");
    let stronger = issue("2", "DEMO-2", "Order stronger tea", "2026-12-03T11:00:00Z");
    let mut writers = [(open(&folder), &leaking), (open(&folder), &stronger)];
    // SQLite has no queue for the lock. A writer that never pauses can keep the other one out until
    // that gives up, but the sync only writes a few times in a row between its requests to Jira.
    for _ in 0..50 {
        let start = &Barrier::new(writers.len());
        thread::scope(|scope| {
            for (store, latest) in &mut writers {
                scope.spawn(move || {
                    start.wait();
                    store.keep_issue("1").unwrap();
                    store.keep_issue("2").unwrap();
                    store.save_issues(&[kettle(), tea()]).unwrap();
                    store.save_issues(std::slice::from_ref(latest)).unwrap();
                });
            }
        });
    }

    let store = open(&folder);
    assert_eq!(store.issue("1").unwrap(), Some(leaking));
    assert_eq!(store.issue("2").unwrap(), Some(stronger));
}

fn attachment(id: &str) -> Attachment {
    Attachment {
        id: id.into(),
        name: "kettle.png".into(),
        size: 3,
        author: None,
        author_id: None,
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

    let attachments = store.attachments("1").unwrap();
    let known: Vec<_> = attachments.iter().map(|a| a.media_id.as_deref()).collect();
    assert_eq!(known, [Some("media-7"), None]);
    assert!(store.save_media_ids("other", "1", &media_ids).is_err());

    assert!(store.remove_attachment("other", "1", "7").is_err());
    let changed = store.remove_attachment("demo", "1", "7").unwrap();
    assert!(changed.issues.contains("1"));
    let attachments = store.attachments("1").unwrap();
    assert_eq!(attachments, [attachment("8")]);
}

#[test]
fn remembers_what_can_be_changed_until_the_issue_changes() {
    let folder = TempDir::new().unwrap();
    let mut store = open(&folder);
    let mut kettle = kettle();
    let from_search = Content {
        fields: Some(Vec::new()),
        ..Default::default()
    };
    let form = Form {
        is_general: false,
        options: None,
        fields: vec![FormField {
            field: Field {
                id: "customfield_7".into(),
                name: "Reviewer".into(),
                kind: FieldType::Person,
            },
            is_required: false,
            has_retired_options: false,
        }],
        can_edit: true,
    };
    let known = |store: &Store| {
        let content = store.issue("1").unwrap().unwrap().content.unwrap();
        content.form
    };
    kettle.content = Some(from_search.clone());
    store.apply(&update(&[kettle.clone()])).unwrap();
    assert_eq!(known(&store), None);

    kettle.content = Some(Content {
        form: Some(form.clone()),
        ..from_search.clone()
    });
    store.save_issues(&[kettle.clone()]).unwrap();
    kettle.content = Some(from_search);
    assert!(store.save_issues(&[kettle.clone()]).unwrap().is_empty());
    assert_eq!(known(&store), Some(form.clone()));

    // Once a day, everything is loaded again, but nobody has to notice.
    let mut full = update(&[kettle.clone()]);
    full.state.fully_synced = full.state.synced;
    assert!(store.apply(&full).unwrap().is_empty());
    assert_eq!(known(&store), None);

    let mut with_rights = kettle.clone();
    with_rights.content.as_mut().unwrap().form = Some(form);
    store.save_issues(&[with_rights]).unwrap();
    kettle.issue.updated = "2026-12-05T10:00:00Z".parse().unwrap();
    kettle.details_from = Some(kettle.issue.updated);
    store.save_issues(&[kettle]).unwrap();
    assert_eq!(known(&store), None);
}

#[test]
fn opens_an_issue_with_fields_of_a_newer_version() {
    let folder = TempDir::new().unwrap();
    let mut store = open(&folder);
    let mut kettle = kettle();
    kettle.content = Some(Content::default());
    store.apply(&update(&[kettle])).unwrap();
    let content = json!({ "fields": [
        { "id": "1", "name": "New", "type": "hologram", "value": { "kind": "hologram", "content": [3] } },
    ] });
    Connection::open(folder.path().join("new folder/fettle.db"))
        .unwrap()
        .execute(
            "UPDATE issue_details SET content = ?1",
            [content.to_string()],
        )
        .unwrap();

    let content = store.issue("1").unwrap().unwrap().content.unwrap();

    let field = &content.fields.unwrap()[0];
    assert_eq!(field.field.kind, FieldType::Other);
    assert_eq!(field.value, FieldValue::Unreadable);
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
