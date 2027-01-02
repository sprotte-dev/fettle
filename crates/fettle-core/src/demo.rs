//! Made-up data for development, started with `bun run demo`. It needs no login and no network,
//! and includes the cases that are hard to find in a real Jira.

use std::{
    collections::HashSet,
    env,
    error::Error,
    fs,
    sync::atomic::{AtomicUsize, Ordering},
};

use jiff::{SignedDuration, Timestamp, civil::date};
use serde_json::{Value, json};

use self::content::SHOWCASE;
use crate::{
    accounts::Accounts,
    app,
    change::{Edit, Rejection, document},
    create::{CreateField, CreateForm, CreateType, Creation, NewIssue},
    fields::{Choice, FieldValue, FilledField, ListValues},
    files::Cache,
    issue::{
        Comment, Content, Deletable, Fields, Issue, IssueDetails, Kind, OwnComments, Parent,
        Person, Priority, Project, Resolution, Status, StatusCategory, Transition, Watching,
    },
    jira::{JiraError, filter::Filter},
    list::{Board, BoardKind, Column, ListId, ListState, Sprint, Swimlane, Swimlanes},
    store::{Changed, Store, StoreError, SyncState, Update, queue::Outcome},
};

pub mod content;
mod fields;
pub mod history;
mod inbox;
pub mod releases;

const SUMMARIES: [&str; 12] = [
    "Kettle does not whistle",
    "Order more tea",
    "Descale the kettle",
    "Label the tea tins",
    "Mug rack wobbles",
    "Timer rings too early",
    "Add oat milk to the shopping list",
    "Biscuits are too close to the sink",
    "Fridge light stays on after the door is closed, but only when nobody is looking",
    "Write down how the coffee machine works",
    "Spoons disappear on Fridays",
    "Try the new teapot",
];
const LABELS: [&str; 4] = [
    "kitchen",
    "urgent",
    "good-first-task",
    "waiting-for-supplier",
];
pub const ACCOUNT: &str = "demo";
pub const SITE: &str = "https://example.atlassian.net";
/// What a list or board of a large project can look like.
const ISSUE_COUNT: usize = 400;
/// The one of `priorities` that Jira fills in.
const DEFAULT_PRIORITY: usize = 2;

/// The people who have a picture. The others show their initials.
const PICTURED: [&str; 2] = ["demo", "sam"];

pub fn is_active() -> bool {
    env::var_os("FETTLE_DEMO").is_some()
}

/// They have a list of their own, so that the demo never gets into the real one.
pub fn accounts() -> Accounts {
    let database = app::database();
    let folder = database.parent().expect("it is in a folder");
    Accounts::new(folder, "demo", "demo-accounts")
}

/// Starts with fresh data.
pub fn prepare(files: &Cache) -> Result<(), Box<dyn Error>> {
    let database = accounts().first_database();
    for ending in ["db", "db-wal", "db-shm"] {
        // The first start has nothing to remove.
        let _ = fs::remove_file(database.with_extension(ending));
    }
    fill(&mut Store::open(&database)?)?;
    content::fill(files)?;
    Ok(())
}

fn fill(store: &mut Store) -> Result<(), StoreError> {
    let now = Timestamp::now();
    let issues: Vec<_> = (1..=ISSUE_COUNT).map(|number| issue(number, now)).collect();
    let ids = |keep: &dyn Fn(&IssueDetails) -> bool| -> Vec<String> {
        let kept = issues.iter().filter(|details| keep(details));
        kept.map(|details| details.issue.id.clone()).collect()
    };
    let is_in = |details: &IssueDetails, key: &str| details.issue.key.starts_with(key);
    let number = |details: &IssueDetails| details.issue.id.parse::<usize>().unwrap_or_default();

    let sprint = |id: &str, name: &str, rest: usize| Sprint {
        id: id.into(),
        name: name.into(),
        is_shortened: false,
        issue_ids: ids(&|details| {
            is_in(details, "TEA") && number(details) < 120 && number(details) / 2 % 2 == rest
        }),
    };
    let sprints = vec![sprint("1", "Earl Grey", 0), sprint("2", "Darjeeling", 1)];
    let update = Update {
        mine: ids(&|details| details.issue.is_mine),
        in_sprint: sprints
            .iter()
            .flat_map(|sprint| sprint.issue_ids.iter().cloned())
            .collect(),
        issues: Vec::new(),
        state: SyncState {
            account: ACCOUNT.into(),
            site: SITE.into(),
            user: me(),
            synced: now,
            fully_synced: now,
        },
    };
    store.apply(&update)?;

    let projects = projects();
    store.save_projects(&[&projects[..], &[project("4", "ATTIC", "Attic")]].concat())?;
    for project in &projects {
        store.choose_project(&project.id, true)?;
    }
    store.save_priorities(&priorities())?;
    store.save_labels(&LABELS.map(str::to_owned))?;
    for project in &projects {
        store.save_people(&project.key, &people())?;
        let types = create_types();
        store.save_create_types("demo", &project.id, &types)?;
        for kind in &types {
            let form = create_form(project, kind);
            store.save_create_form("demo", &project.id, &kind.kind.id, &form)?;
        }
    }

    store.save_statuses("1", &statuses())?;
    // Service desks have many statuses, and most of them are empty.
    let unused = [
        ("6", "Reopened", StatusCategory::ToDo),
        ("7", "Waiting for supplier", StatusCategory::InProgress),
        ("8", "Escalated", StatusCategory::InProgress),
        ("9", "Declined", StatusCategory::Done),
    ]
    .map(new_status);
    store.save_statuses("2", &[&statuses()[..], &unused].concat())?;

    let synced = ListState {
        synced: Some(now),
        ..Default::default()
    };
    let list = |id: &str| ListId::Project(id.into());
    let board = |id: &str| ListId::Board(id.into());
    store.save_list(&list("1"), &ids(&|details| is_in(details, "KITCHEN")))?;
    store.save_list_state(
        &list("1"),
        &ListState {
            is_shortened: true,
            ..synced.clone()
        },
    )?;
    store.save_list(&list("2"), &ids(&|details| is_in(details, "TEA")))?;
    store.save_list_state(&list("2"), &synced)?;
    // Loads forever.
    store.save_list_state(
        &list("3"),
        &ListState {
            is_loading: true,
            ..Default::default()
        },
    )?;
    store.save_list_state(
        &ListId::Releases("3".into()),
        &ListState {
            is_loading: true,
            ..Default::default()
        },
    )?;

    let is_urgent = |details: &IssueDetails| details.issue.fields.labels.contains(&"urgent".into());
    let column = |name: &str, status_ids: &[&str]| Column {
        name: name.into(),
        status_ids: status_ids.iter().map(|id| (*id).to_owned()).collect(),
    };
    store.save_board(&Board {
        id: "1".into(),
        name: "Kitchen board".into(),
        project_id: "1".into(),
        kind: BoardKind::Kanban,
        columns: Some(vec![
            // Jira sends this column for every Kanban board.
            column("Backlog", &[]),
            column("To do", &["1"]),
            column("In progress", &["2", "3"]),
            column("Done", &["4", "5"]),
        ]),
        sprints: Vec::new(),
        swimlanes: Some(Swimlanes::Queries {
            lanes: vec![Swimlane {
                id: "1".into(),
                name: "Urgent".into(),
                issue_ids: ids(&|details| is_in(details, "KITCHEN") && is_urgent(details)),
            }],
            rest: "Everything Else".into(),
        }),
    })?;
    store.save_list(&board("1"), &ids(&|details| is_in(details, "KITCHEN")))?;
    store.save_list_state(&board("1"), &synced)?;

    store.save_list(&board("2"), &update.in_sprint)?;
    store.save_list_state(&board("2"), &synced)?;
    store.save_board(&Board {
        id: "2".into(),
        name: "Tea shop sprint".into(),
        project_id: "2".into(),
        kind: BoardKind::Scrum,
        columns: Some(vec![
            column("To do", &["1"]),
            column("In progress", &["2"]),
            column("Review", &["3"]),
            column("Done", &["4", "5"]),
        ]),
        sprints,
        swimlanes: Some(Swimlanes::Assignee {
            unassigned_first: false,
        }),
    })?;
    store.save_board(&Board {
        id: "3".into(),
        name: "Private board".into(),
        project_id: "2".into(),
        kind: BoardKind::Kanban,
        columns: None,
        sprints: Vec::new(),
        swimlanes: None,
    })?;
    store.save_list_state(
        &board("3"),
        &ListState {
            error: Some("You are not allowed to see the filter of this board.".into()),
            ..Default::default()
        },
    )?;

    let favourites = [
        filter("1", "Urgent in the kitchen"),
        filter("2", "Shared by someone who left"),
        filter("3", "Everything about mugs"),
    ];
    store.save_filters(&favourites)?;
    for Filter { id, name, .. } in &favourites[..2] {
        store.choose_filter(id, name, true)?;
    }
    let list = |id: &str| ListId::Filter(id.into());
    store.save_list(
        &list("1"),
        &ids(&|details| is_in(details, "KITCHEN") && is_urgent(details)),
    )?;
    store.save_list_state(&list("1"), &synced)?;
    store.save_list_state(
        &list("2"),
        &ListState {
            error: Some(JiraError::FilterGone.to_string()),
            ..Default::default()
        },
    )?;
    let (view, _) = store.save_view(
        None,
        "Kettles in progress",
        &json!({
            "list": { "kind": "project", "id": "2" },
            "filter": {
                "text": "kettle", "status": ["In progress", "In review"], "assignee": [],
                "priority": [], "type": [], "label": [],
            },
            "arrangement": { "sort": "priority", "group": "assignee" },
            "names": {},
        }),
    )?;
    let finished = "statusCategory = Done ORDER BY updated DESC";
    let query = ListId::Query(finished.into());
    store.save_list(
        &query,
        &ids(&|details| details.issue.status.category == StatusCategory::Done)[..40],
    )?;
    store.save_list_state(&query, &synced)?;
    store.save_view(
        None,
        "Finished lately",
        &json!({
            "list": query,
            "filter": {
                "text": "", "status": [], "assignee": [], "priority": [], "type": [], "label": [],
            },
            "arrangement": { "sort": "jira", "group": "none" },
            "names": {},
        }),
    )?;
    store.save_dashboards(
        "demo",
        &json!([{
            "id": "1",
            "name": "Today",
            "columns": [
                [
                    { "source": { "kind": "mine" }, "rows": 10 },
                    { "source": { "kind": "saved", "id": view }, "rows": 5 },
                ],
                [
                    { "source": { "kind": "filter", "id": "1" }, "rows": 5 },
                    { "source": { "kind": "board", "id": "2" }, "rows": 10 },
                ],
            ],
        }]),
    )?;

    store.save_issues(&issues)?;
    releases::fill(store, &issues)?;
    let mut known = HashSet::new();
    for IssueDetails { issue, .. } in &issues {
        let (project, kind) = (&issue.fields.project, &issue.fields.kind);
        if let (Some(project), Some(kind)) = (project, kind)
            && known.insert((&project.id, &kind.id))
        {
            store.save_tabs("demo", issue, &fields::tabs(project))?;
        }
    }
    store.save_site_fields(&fields::of_site(), &[fields::FLAG.into()])?;
    store.save_has_watching(true)?;
    load_values(store, fields::FLAG)?;
    for id in fields::CHOSEN {
        choose_field(store, id, true)?;
    }
    inbox::fill(store, &issues, now)?;

    store.change("2", Edit::Status(statuses()[1].clone().into()))?;
    let change = store
        .next_change("demo", &Default::default())?
        .expect("it was just made");
    let rejection = Rejection {
        reason: "Someone else changed the status to In review.".into(),
        is_conflict: true,
        is_incomplete: false,
        has_arrived: false,
        in_jira: None,
    };
    let current = None;
    store.settle(&change, Outcome::Rejected { rejection, current })?;
    store.change("2", Edit::Comment("The green one is empty.".into()))?;
    store.change("4", Edit::Summary("Label all tea tins".into()))?;
    Ok(())
}

/// Also loads what only Jira knows, like the next sync would.
pub fn choose_field(store: &mut Store, id: &str, is_chosen: bool) -> Result<Changed, StoreError> {
    let changed = store.choose_field(id, is_chosen)?;
    load_values(store, id)?;
    Ok(changed)
}

/// What only Jira knows about issues that are saved in part.
fn load_values(store: &mut Store, id: &str) -> Result<(), StoreError> {
    let issues = store.issues()?;
    let ids: Vec<_> = issues.iter().map(|issue| issue.id.clone()).collect();
    let complete = store.complete_ids(&ids, &store.fields_to_load()?, false)?;
    let mut values = Vec::new();
    for issue in issues {
        if complete.contains(&issue.id) {
            continue;
        }
        let filled = fields::filled(issue.id.parse().unwrap_or_default(), issue.updated);
        let field = filled.into_iter().find(|filled| filled.field.id == id);
        values.push((issue.id, field.map(|FilledField { value, .. }| value)));
    }
    store.save_list_values(id, &values)
}

/// Even numbers belong to the tea shop, odd ones to the kitchen.
fn issue(number: usize, now: Timestamp) -> IssueDetails {
    let project = project_of(number);
    let hours = (number * number / 40 + 1) as i64;
    let updated = now - SignedDuration::from_hours(hours);
    let is_mine = number % 5 == 2 || number % 7 == 1;
    let kind = [
        ("Bug", false),
        ("Task", false),
        ("Story", false),
        ("Subtask", true),
    ][number / 2 % 4];
    IssueDetails {
        issue: Issue {
            id: number.to_string(),
            key: key(number),
            summary: summary(number).into(),
            status: status(number),
            priority: (!number.is_multiple_of(6)).then(|| priorities()[number % 5].clone()),
            assignee: match number % 4 {
                _ if is_mine => Some(me()),
                0 => None,
                rest => Some(people()[rest - 1].clone()),
            },
            updated,
            is_mine,
            in_sprint: false,
            is_flagged: false,
            impediment: None,
            fields: Fields {
                kind: Some(Kind {
                    id: kind.0.into(),
                    name: kind.0.into(),
                    is_subtask: kind.1,
                }),
                labels: LABELS[..number % 9 % 4]
                    .iter()
                    .map(|label| (*label).to_owned())
                    .collect(),
                parent: (number > 8 && number.is_multiple_of(3)).then(|| Parent {
                    id: (number % 2 + 2).to_string(),
                    key: format!("{}-{}", project.key, number % 2 + 2),
                    summary: "Open the tea room".into(),
                }),
                due: (number.is_multiple_of(5)).then(|| date(2027, 1, (number % 28 + 1) as i8)),
                reporter: Some(people()[number % 3].clone()),
                creator: None,
                created: Some(updated - SignedDuration::from_hours(48)),
                // The customers of the tea shop can see its issues.
                has_customers: Some(project.key == "TEA"),
                watching: Some(Watching {
                    is_watching: number.is_multiple_of(2),
                    count: (number % 4 + 1) as u32,
                }),
                is_locked: false,
                project: Some(project),
                others: ListValues::new(),
            },
            is_complete: true,
        },
        // Issues of others are only saved in part.
        details_from: is_mine.then_some(updated),
        description: (is_mine && !number.is_multiple_of(5)).then(|| description(number)),
        transitions: is_mine.then(|| transitions(number)),
        resolution: None,
        comments: if is_mine {
            comments(number, updated)
        } else {
            Vec::new()
        },
        comment_count: match number {
            SHOWCASE => content::COMMENTS,
            _ if is_mine => 3,
            _ => 0,
        },
        content: is_mine.then(|| content::content(number, updated)),
        tabs: None,
        own_comments: OwnComments::default(),
    }
}

/// Creates an issue like Jira would.
pub fn create(store: &mut Store, new: NewIssue) -> Result<(Creation, Changed), StoreError> {
    // The demo starts fresh with the app. Removing a project must never free up an ID.
    static NEXT: AtomicUsize = AtomicUsize::new(ISSUE_COUNT + 1);
    let number = NEXT.fetch_add(1, Ordering::Relaxed);
    let now = Timestamp::now();
    let id = number.to_string();
    let key = format!("{}-{number}", new.project.key);
    let form = fields::form(&new.project);
    let (due, others) = fields::split_due(new.fields);
    let details = IssueDetails {
        issue: Issue {
            id: id.clone(),
            key: key.clone(),
            summary: new.summary,
            status: statuses()[0].clone(),
            priority: new
                .priority
                .or_else(|| priorities().get(DEFAULT_PRIORITY).cloned()),
            assignee: new.assignee,
            updated: now,
            is_mine: false,
            in_sprint: false,
            is_flagged: false,
            impediment: None,
            fields: Fields {
                kind: Some(new.kind),
                labels: new.labels,
                parent: new.parent,
                due,
                reporter: Some(me()),
                creator: Some(me()),
                created: Some(now),
                has_customers: Some(new.project.key == "TEA"),
                watching: Some(Watching {
                    is_watching: true,
                    count: 1,
                }),
                is_locked: false,
                project: Some(new.project),
                others: ListValues::new(),
            },
            is_complete: true,
        },
        details_from: Some(now),
        content: Some(Content {
            web_links: Some(Vec::new()),
            fields: Some(others),
            form: Some(form),
            rights: Some(content::ALL_RIGHTS),
            deletable: Some(Deletable::All),
            ..Default::default()
        }),
        tabs: None,
        own_comments: OwnComments::default(),
        description: new.description,
        transitions: Some(transitions(number)),
        resolution: None,
        comments: Vec::new(),
        comment_count: 0,
    };
    let changed = store.save_created("demo", Some(&details))?;
    Ok((Creation::Created { key, id: Some(id) }, changed))
}

fn create_types() -> Vec<CreateType> {
    [
        ("Epic", 1),
        ("Story", 0),
        ("Task", 0),
        ("Bug", 0),
        ("Subtask", -1),
    ]
    .map(|(name, level)| CreateType {
        kind: Kind {
            id: name.into(),
            name: name.into(),
            is_subtask: level < 0,
        },
        level: Some(level),
    })
    .into()
}

fn create_form(project: &Project, kind: &CreateType) -> CreateForm {
    use CreateField::{Assignee, Description, Labels, Parent, Priority, Summary};
    let name = kind.kind.name.as_str();
    let (others, options) = fields::for_new(project, name);
    let priority = priorities()[DEFAULT_PRIORITY].clone();
    let priority = Choice {
        id: priority.id,
        name: priority.name,
    };
    let mut defaults = fields::defaults(&others, name);
    defaults.insert("priority".into(), FieldValue::Choices(vec![priority]));
    CreateForm {
        others,
        options,
        defaults,
        fields: match name {
            "Epic" => vec![Summary, Description, Assignee],
            _ => vec![Summary, Description, Assignee, Priority, Labels, Parent],
        },
        required: vec![Summary],
        priorities: priorities(),
        // Fettle cannot create these.
        unsupported: match (name, project.key.as_str()) {
            ("Epic", "TEA") => vec!["Affected devices".into()],
            _ => Vec::new(),
        },
        needs_reporter: false,
        has_customers: Some(project.key == "TEA"),
    }
}

fn project_of(number: usize) -> Project {
    let [kitchen, tea, ..] = projects();
    if number.is_multiple_of(2) {
        tea
    } else {
        kitchen
    }
}

fn key(number: usize) -> String {
    format!("{}-{number}", project_of(number).key)
}

fn summary(number: usize) -> &'static str {
    SUMMARIES[number * 7 % SUMMARIES.len()]
}

fn status(number: usize) -> Status {
    let statuses = statuses();
    statuses[number * 3 / 2 % statuses.len()].clone()
}

fn transitions(number: usize) -> Vec<Transition> {
    let transition = |to: Status| Transition {
        has_unknown_form: false,
        id: format!("to-{}", to.id),
        needs_input: false,
        fields: match to.id.as_str() {
            "3" => fields::for_review(number),
            _ => Vec::new(),
        },
        optional: Some(fields::optional(number, &to.id)),
        options: Default::default(),
        resolutions: match to.category {
            StatusCategory::Done => ["Done", "Won't do", "Duplicate"]
                .map(|name| Resolution {
                    id: name.into(),
                    name: name.into(),
                })
                .into(),
            _ => Vec::new(),
        },
        to,
    };
    // Some issues cannot be finished right away.
    let is_allowed = |status: &Status| status.id != "4" || !number.is_multiple_of(4);
    statuses()
        .into_iter()
        .filter(is_allowed)
        .map(transition)
        .collect()
}

fn paragraph(text: &str) -> Value {
    json!({ "type": "paragraph", "content": [{ "type": "text", "text": text }] })
}

fn description(number: usize) -> Value {
    if number == SHOWCASE {
        return content::description();
    }
    let mut content = vec![
        paragraph("It happens every morning, right when the first visitors arrive."),
        paragraph("The spare one is in the cupboard next to the window."),
    ];
    // Too much for plain text.
    if number.is_multiple_of(3) {
        let item = |words: &str| json!({ "type": "listItem", "content": [paragraph(words)] });
        content.push(
            json!({ "type": "bulletList", "content": [item("Fill it"), item("Switch it on")] }),
        );
        content.push(json!({ "type": "panel", "attrs": { "panelType": "info" }, "content": [paragraph("Mind the steam.")] }));
    }
    json!({ "type": "doc", "version": 1, "content": content })
}

fn comments(number: usize, updated: Timestamp) -> Vec<Comment> {
    if number == SHOWCASE {
        let all = content::comments(updated);
        return all[all.len() - 20..].to_vec();
    }
    let texts = [
        "I can have a look tomorrow.",
        "Thanks! No hurry.",
        "It works again.",
    ];
    texts
        .iter()
        .enumerate()
        .map(|(index, text)| Comment {
            id: format!("{number}-{index}"),
            parent_id: (index == 1).then(|| format!("{number}-0")),
            // The user can only change their own.
            author: Some(match (number % 2, index) {
                (0, 2) => me(),
                _ => people()[(number + index) % 3].clone(),
            }),
            created: updated - SignedDuration::from_hours(3 - index as i64),
            updated: (index == 0).then_some(updated),
            body: if (number, index) == (inbox::MENTIONED, 2) {
                inbox::mention()
            } else {
                document(text)
            },
            is_waiting: false,
            is_internal: number.is_multiple_of(2) && index == 1,
        })
        .collect()
}

fn new_status((id, name, category): (&str, &str, StatusCategory)) -> Status {
    Status {
        id: id.into(),
        name: name.into(),
        category,
    }
}

fn statuses() -> [Status; 5] {
    [
        ("1", "To do", StatusCategory::ToDo),
        ("2", "In progress", StatusCategory::InProgress),
        ("3", "In review", StatusCategory::InProgress),
        ("4", "Done", StatusCategory::Done),
        ("5", "Cancelled", StatusCategory::Done),
    ]
    .map(new_status)
}

fn priorities() -> Vec<Priority> {
    ["Highest", "High", "Medium", "Low", "Lowest"]
        .iter()
        .zip(1..)
        .map(|(name, id)| Priority {
            id: id.to_string(),
            name: (*name).into(),
        })
        .collect()
}

fn projects() -> [Project; 3] {
    [
        project("1", "KITCHEN", "Kitchen"),
        project("2", "TEA", "Tea shop"),
        project("3", "GARDEN", "Garden"),
    ]
}

fn project(id: &str, key: &str, name: &str) -> Project {
    Project {
        id: id.into(),
        key: key.into(),
        name: name.into(),
    }
}

fn filter(id: &str, name: &str) -> Filter {
    Filter {
        id: id.into(),
        name: name.into(),
        jql: String::new(),
    }
}

fn person(id: &str, name: &str) -> Person {
    Person {
        id: id.into(),
        name: name.into(),
        picture: PICTURED.contains(&id).then(|| picture(id)),
    }
}

fn picture(id: &str) -> String {
    format!("https://pictures.example/{id}")
}

fn me() -> Person {
    person("demo", "Demo Person")
}

fn people() -> [Person; 3] {
    [
        person("sam", "Sam Potter"),
        person("alex", "Alex Mug"),
        person("kim", "Kim Kettle"),
    ]
}

#[cfg(test)]
mod tests {
    use crate::files::{MOST_BYTES, Size};

    use super::*;

    fn demo() -> (tempfile::TempDir, Store) {
        let folder = tempfile::TempDir::new().unwrap();
        let mut store = Store::open(&folder.path().join("fettle.db")).unwrap();
        fill(&mut store).unwrap();
        (folder, store)
    }

    #[test]
    fn creation_after_removing_a_project_preserves_the_remaining_issues() {
        let (_folder, mut store) = demo();
        store.choose_project("1", false).unwrap();
        let existing = store.issue("326").unwrap().unwrap();
        let new = NewIssue {
            project: projects()[1].clone(),
            kind: create_types()[2].kind.clone(),
            summary: "Order cups".into(),
            description: None,
            assignee: None,
            priority: None,
            labels: Vec::new(),
            parent: None,
            fields: Vec::new(),
            emptied: Vec::new(),
            needs_reporter: false,
        };
        let (Creation::Created { id: Some(id), .. }, _) = create(&mut store, new).unwrap() else {
            panic!("expected a new issue");
        };
        assert!(id.parse::<usize>().unwrap() > ISSUE_COUNT);
        assert_eq!(store.issue("326").unwrap().unwrap(), existing);
        assert_eq!(
            store.issue(&id).unwrap().unwrap().issue.summary,
            "Order cups"
        );
    }

    #[test]
    fn links_and_uploads_add_content_to_partial_issues() {
        let (folder, mut store) = demo();
        store
            .save_media_ids("demo", "3", &Default::default())
            .unwrap();
        for id in ["3", "5", "6"] {
            assert!(store.issue(id).unwrap().unwrap().content.is_none());
        }
        content::add_link(&mut store, "1", "3", "5").unwrap();
        for (id, other) in [("3", "5"), ("5", "3")] {
            let details = store.issue(id).unwrap().unwrap();
            assert_eq!(details.content.unwrap().links[0].issue.id, other);
            assert_eq!(details.details_from, None);
        }

        let cache = Cache::new(folder.path().join("files"));
        let path = cache.unfinished().unwrap();
        fs::File::create(&path)
            .unwrap()
            .set_len(MOST_BYTES + 1)
            .unwrap();
        // The commands of the app do it in one transaction.
        let attach = |store: &mut Store| {
            store.write_for("demo", |store| {
                content::attach(store, &cache, "6", "menu.txt", &path)
            })
        };
        assert!(matches!(
            attach(&mut store),
            Err(StoreError::DemoFileTooLarge)
        ));
        fs::write(&path, "tea").unwrap();
        attach(&mut store).unwrap();
        let attachments = store.attachments("6").unwrap();
        assert_eq!(attachments.len(), 1);
        let kept = cache.find("demo", &attachments[0].id, Size::Full).unwrap();
        assert_eq!(fs::read(kept).unwrap(), b"tea");
    }

    #[test]
    fn only_images_get_thumbnails() {
        let folder = tempfile::TempDir::new().unwrap();
        let cache = Cache::new(folder.path().join("files"));
        content::fill(&cache).unwrap();
        for id in ["4", "5", "6"] {
            assert!(cache.find("demo", id, Size::Full).is_some());
            assert!(cache.find("demo", id, Size::Small).is_none());
        }
        assert!(cache.find("demo", "1", Size::Small).is_some());
    }

    #[test]
    fn the_demo_covers_the_hard_cases() {
        let (_folder, store) = demo();

        let current = store.list(&ListId::Sprint).unwrap().issues;
        assert_eq!(current.len(), 59);
        assert!(store.issue("8").unwrap().unwrap().issue.in_sprint);
        assert!(store.issue("62").unwrap().unwrap().issue.in_sprint);
        let board = |id: &str| store.board(id).unwrap().unwrap();
        let state = |id| store.list(&id).unwrap().state;
        assert!(board("1").columns.unwrap()[0].status_ids.is_empty());
        assert_eq!(board("2").sprints.len(), 2);
        assert!(board("3").columns.is_none());
        assert!(state(ListId::Board("3".into())).error.is_some());
        assert!(state(ListId::Project("3".into())).is_loading);
        let failed = store.list_states().unwrap().into_iter();
        let failed = failed.filter(|(_, state)| state.error.is_some());
        let failed: Vec<_> = failed.map(|(list, _)| list).collect();
        assert_eq!(failed.len(), 2);
        assert!(failed.contains(&ListId::Board("3".into())));
        assert!(failed.contains(&ListId::Filter("2".into())));
        assert!(
            !store
                .list(&ListId::Filter("1".into()))
                .unwrap()
                .issues
                .is_empty()
        );
        assert_eq!(
            (store.inbox().unwrap().len(), store.unread_issues().unwrap()),
            (9, 6)
        );
        assert_eq!(store.filters().unwrap().len(), 3);
        let mut projects = store.projects().unwrap().into_iter();
        let kitchen = projects.find(|choice| choice.project.key == "KITCHEN");
        let releases = kitchen.unwrap().releases;
        assert_eq!(releases.len(), 5);
        assert!(releases[..4].iter().all(|release| release.issues.done > 0));
        assert_eq!(releases[4].issues, Default::default());
        assert_eq!(store.views().unwrap().len(), 2);
        let dashboards = store.dashboards().unwrap().unwrap();
        let kettles = &dashboards[0]["columns"][0][1]["source"]["id"];
        assert!(
            store
                .views()
                .unwrap()
                .iter()
                .any(|view| *kettles == view.id)
        );
        assert_eq!(store.issue("3").unwrap().unwrap().details_from, None);
        let changes = store.changes().unwrap();
        assert_eq!((changes.waiting, changes.rejected.len()), (2, 1));
        let projects = store.projects().unwrap();
        assert_eq!(projects.iter().filter(|choice| choice.is_chosen).count(), 3);
        assert!(
            projects
                .iter()
                .any(|choice| choice.project.key == "ATTIC" && !choice.is_chosen)
        );
    }
}
