//! A simulated Jira whose issues change between the syncs, and a temporary database.

mod board;
mod create;
pub mod files;
mod filter;
mod issue;
mod release;
mod search;

use std::{
    borrow::Cow,
    path::{Path, PathBuf},
    sync::{Arc, Mutex, MutexGuard},
};

pub use self::release::release;
use fettle_core::{
    credentials::Credentials,
    issue::{Issue, IssueDetails, Person, Status, StatusCategory},
    logins::Logins,
    store::Store,
    sync::Syncer,
};
use rusqlite::Connection;
use serde_json::{Value, json};
use tempfile::TempDir;
use wiremock::{Mock, MockServer, Request, ResponseTemplate, matchers::any};

use crate::vault::{TestVault, logins};

const SPRINT_FIELD: &str = "customfield_10020";
/// What Jira's own dialog for editing an issue shows.
pub const TABS: &str = "/secure/QuickEditIssue!default.jspa";
/// What the page of a board in Jira shows.
pub const SWIMLANES: &str = "/rest/greenhopper/1.0/xboard/work/allData.json";
const CUSTOM: &str = "com.atlassian.jira.plugin.system.customfieldtypes:";
const TIME: &str = "2026-12-01T10:00:00.000+0100";
/// The project of all issues, unless a test says otherwise.
pub const PROJECT: u64 = 10;
pub const ME: &str = "me";
pub const SAM: &str = "sam";

/// The ID, name and category of every status.
const STATUSES: [(&str, &str, &str); 3] = [
    ("1", "To Do", "new"),
    ("2", "In Progress", "indeterminate"),
    ("3", "Done", "done"),
];

#[derive(Clone)]
pub struct FakeIssue {
    pub id: u64,
    pub summary: &'static str,
    pub status: String,
    pub assignee: Option<String>,
    pub sprint: Option<u64>,
    /// The ID of its project. Both projects have the key DEMO.
    pub project: u64,
    /// Every other field, as Jira sends it.
    pub fields: Value,
    /// The JSON Jira received for every comment.
    pub comments: Vec<Value>,
    /// What others have changed, as Jira sends it.
    pub history: Vec<Value>,
    pub is_watched: bool,
    /// Whether a search for recent changes finds it.
    pub changed: bool,
    /// Counts the changes from Fettle. Every one of them moves the time of the last update.
    pub version: u32,
}

/// A filter that is saved in Jira.
#[derive(Clone)]
pub struct FakeFilter {
    pub id: u64,
    pub name: &'static str,
    pub is_favourite: bool,
    pub jql: &'static str,
    /// The IDs of the issues it finds.
    pub issues: Vec<u64>,
}

#[derive(Default)]
pub struct FakeJira {
    /// The ID of the user who is logged in, or `None` for `ME`.
    pub user: Option<&'static str>,
    pub issues: Vec<FakeIssue>,
    pub active_sprints: Vec<u64>,
    pub has_sprint_field: bool,
    pub rejects_login: bool,
    /// The token is not valid any more. Jira treats requests for issues like those of a stranger.
    pub is_logged_out: bool,
    pub fails_after_login: bool,
    pub fails_to_search: bool,
    /// An issue whose ID is listed but whose details are missing from search results.
    pub missing_details: Option<u64>,
    /// A path that Jira answers with this status.
    pub failing: Option<(&'static str, u16)>,
    /// After this many more changes, Jira answers everything with this status.
    pub stops_after: Option<(usize, u16)>,
    /// Changes arrive, but Fettle does not learn about it.
    pub loses_responses: bool,
    /// Something in between answers changes with this body and success. Jira never gets them.
    pub intercepts_changes: Option<&'static str>,
    /// Changes arrive, but something in between replaces Jira's empty answer.
    pub replaces_answers: bool,
    /// An issue with too many changes, and how many seconds Jira wants to wait.
    pub busy: Option<(u64, u64)>,
    /// Jira does not care that a reply should be internal.
    pub publishes_replies: bool,
    /// The user is not allowed to delete comments, not even their own.
    pub keeps_comments: bool,
    /// Comments that Jira counts but does not send.
    pub hidden_comments: usize,
    /// An issue that Jira cannot show or change because of an error of its own.
    pub breaks_at: Option<u64>,
    /// The same for every issue with a smaller ID.
    pub breaks_below: u64,
    /// The request for only this issue fails as a whole.
    pub fails_to_retry: bool,
    /// Changes arrive and are confirmed, but Jira cannot show the issue after that.
    pub breaks_after_change: bool,
    /// Finishing an issue requires a resolution.
    pub asks_for_resolution: bool,
    /// It also asks for these fields, by ID.
    pub asks_for_fields: Value,
    /// The boards of `PROJECT`, by ID, with the name of their type. Their IDs are also those of
    /// their filters.
    pub boards: Vec<(u64, &'static str)>,
    /// What the page of every board in Jira says about swimlanes.
    pub swimlanes: Value,
    pub filters: Vec<FakeFilter>,
    /// The releases of `PROJECT`, as Jira sends them.
    pub releases: Vec<Value>,
    /// The JQL of every search for the issues of a filter.
    pub filter_searches: Vec<String>,
    /// A board that the user may not see.
    pub forbidden_board: Option<u64>,
    /// Someone deletes the oldest comments of an issue whenever Fettle loads a page of them.
    pub loses_comments: bool,
    /// A status that no issue can get.
    pub forbidden_status: Option<&'static str>,
    /// Why Jira refuses every change.
    pub refusal: Option<&'static str>,
    /// The mark of every issue that was created with one, by ID.
    pub marks: Vec<(u64, Value)>,
    /// The JSON Jira received for every new issue.
    pub created: Vec<Value>,
    /// What the search still answers with, except for issues that have to be up to date.
    pub outdated: Option<Vec<FakeIssue>>,
    /// Where the files of attachments are, which is not where Jira is.
    pub file_server: String,
    /// The IDs of attachments with their media ID, which the address of the file contains.
    pub media: Vec<(&'static str, &'static str)>,
    /// The largest file that Jira accepts.
    pub upload_limit: u64,
    /// The ends of every link, as Fettle has sent them.
    pub new_links: Vec<Value>,
    /// The links of every issue to other websites, as Jira sends them.
    pub web_links: Vec<Value>,
    /// The administrators have turned off links.
    pub has_no_links: bool,
    /// Nobody can watch issues.
    pub has_no_watching: bool,
    /// Issues whose fields nobody can change.
    pub locked: Vec<u64>,
    /// A project that is gone. Jira refuses every search that names it.
    pub gone_project: Option<u64>,
    /// The JQL of every search that loaded full issues.
    pub full_searches: Vec<String>,
    /// The IDs of all issues that were loaded for a list.
    pub loaded: Vec<String>,
    /// Whether `PROJECT` is a service project.
    pub has_customers: bool,
    /// The type of `PROJECT` when asked for it directly.
    pub project_type: Option<&'static str>,
    /// Issues of a service project that nobody has requested in its portal.
    pub has_no_requests: bool,
    /// Someone makes a comment public right before Jira gets its new text.
    pub publishes_before_edits: bool,
    /// How Jira answers when an internal comment gets its formatting.
    pub formatting_error: Option<u16>,
    /// The next request for the formatting gets no answer. Turns `false` when it arrives.
    pub hangs_at_formatting: bool,
    /// The ID, name and type of the fields that a team has added. The user can change all of them.
    pub custom_fields: Vec<(&'static str, &'static str, &'static str)>,
    /// The one of the custom fields that flags an issue. Its name is in the user's language.
    pub flag: Option<&'static str>,
    /// What the user can choose for it, by ID and name. Only the form of an issue says it.
    pub flag_options: Vec<(&'static str, &'static str)>,
    /// Replaces what the form says about the field for flags.
    pub flag_meta: Option<(&'static str, Value)>,
    /// Whether an issue needs a reporter. `None` when the user must not change it.
    pub needs_reporter: Option<bool>,
    /// The one of the custom fields that a search cannot use, as a search calls it.
    pub unsearchable: Option<&'static str>,
    /// Those of the custom fields that only `PROJECT` has.
    pub fields_of_project: Vec<&'static str>,
    /// The tabs on the page of every issue, with the IDs of their fields.
    pub tabs: Vec<(&'static str, &'static [&'static str])>,
    /// The user must not change any issue.
    pub refuses_edits: bool,
}

impl FakeJira {
    fn answer_tabs(&self, request: &Request) -> ResponseTemplate {
        let id = request
            .url
            .query_pairs()
            .find(|(name, _)| name == "issueId");
        let (_, id) = id.unwrap();
        assert!(self.issues.iter().any(|issue| issue.id.to_string() == id));
        if self.refuses_edits {
            return ResponseTemplate::new(400).set_body_json(json!({ "errorMessages": ["No."] }));
        }
        let tabs = self.tabs.iter().enumerate();
        let fields = tabs.flat_map(|(position, (label, fields))| {
            let tab = json!({ "label": label, "position": position });
            let field = move |id| json!({ "id": id, "label": "A field", "tab": tab });
            fields.iter().map(field)
        });
        // Jira does not sort them by tab.
        let fields: Vec<_> = fields.rev().collect();
        ok(json!({ "fields": fields }))
    }

    fn answer(&mut self, request: &Request) -> ResponseTemplate {
        let method = request.method.as_str();
        let path = request.url.path();
        let path = path.strip_prefix("/rest/api/3/").unwrap_or(path);
        if self.rejects_login {
            return ResponseTemplate::new(401);
        }
        if let Some((0, status)) = self.stops_after {
            return ResponseTemplate::new(status);
        }
        if let Some((_, status)) = self.failing.filter(|(failing, _)| *failing == path) {
            return ResponseTemplate::new(status);
        }
        if self.is_logged_out && path == "myself" {
            return ResponseTemplate::new(401);
        }
        if path == "myself" {
            return ok(user(self.user.unwrap_or(ME)));
        }
        if self.fails_after_login {
            return ResponseTemplate::new(503);
        }
        if path == TABS {
            return self.answer_tabs(request);
        }
        if path == SWIMLANES {
            return ok(json!({ "swimlanesData": self.swimlanes }));
        }
        if let Some(path) = path.strip_prefix("/rest/agile/1.0/board") {
            return self.answer_board(path, request);
        }
        if let Some(path) = path.strip_prefix("/rest/servicedeskapi/request/") {
            let (id, suffix) = path.split_once('/').unwrap();
            assert!(!id.is_empty());
            assert_eq!((method, suffix), ("POST", "comment"));
            return self.answer_issue(id, "internal comment", request);
        }
        if let Some(path) = path.strip_prefix("attachment/") {
            return match method {
                "DELETE" => self.delete_file(path),
                _ => self.answer_file(path),
            };
        }
        if let Some(path) = path.strip_prefix("issueLink") {
            return self.answer_link(path, request);
        }
        if let Some(id) = path
            .strip_prefix("issue/")
            .and_then(|path| path.strip_suffix("/attachments"))
        {
            return self.receive_file(id, request);
        }
        if let Some((_, id)) = path.split_once("/remotelink") {
            return self.answer_web_link(id, request);
        }
        if let Some(path) = path.strip_prefix("filter/") {
            return self.answer_filter(path, request);
        }
        if let Some(path) = path.strip_prefix("version") {
            return self.answer_release(path, request);
        }
        if path == "issue" {
            assert_eq!(method, "POST");
            return self.create(request);
        }
        if let Some(path) = path.strip_prefix("issue/createmeta/") {
            assert_eq!(method, "GET");
            return self.answer_createmeta(path, request);
        }
        if let Some(path) = path.strip_prefix("issue/")
            && path != "bulkfetch"
        {
            let id = path.split('/').next().unwrap();
            assert!(!id.is_empty());
            return self.answer_issue(id, &path[id.len()..], request);
        }
        match path {
            "field" => ok(self.all_fields()),
            "user/assignable/search" => ok(json!([user(SAM), user(ME), {
                "accountId": "bot", "displayName": "Bot", "active": true, "accountType": "app",
            }])),
            "project/search" => page(json!([
                { "id": PROJECT.to_string(), "key": "DEMO", "name": "Demo" },
                { "id": "11", "key": "TEA", "name": "Tea shop" },
            ])),
            // Jira names every type of issue with its statuses, in no order.
            "project/10/version" => self.list_releases(),
            "project/11/version" => page(json!([])),
            "project/11/statuses" => refused("No project could be found."),
            "project/10/statuses" => ok(json!([
                { "name": "Task", "statuses": [status_json("3"), status_json("1")] },
                { "name": "Bug", "statuses": [status_json("2"), status_json("1")] },
            ])),
            "project/10" => ok(json!({ "projectTypeKey": self.project_type.unwrap() })),
            "priority/search" => page(json!([{ "id": "2", "name": "High" }])),
            "label" => page(json!(["tea"])),
            "configuration" => ok(json!({
                "watchingEnabled": !self.has_no_watching,
                "issueLinkingEnabled": !self.has_no_links,
            })),
            "mypermissions" => {
                let rights = param(request, "permissions").unwrap();
                let rights = rights.split(',').map(|name| {
                    let has = !name.contains("_ALL_")
                        && !(self.keeps_comments && name.starts_with("DELETE"));
                    (name.to_owned(), json!({ "havePermission": has }))
                });
                ok(json!({ "permissions": rights.collect::<serde_json::Map<_, _>>() }))
            }
            "comment/list" => ok(issue::listed_comments(&self.issues, request)),
            "issue/bulkfetch" => self.bulk(request),
            "changelog/bulkfetch" => ok(self.history(request)),
            "search/jql" if method == "GET" => self.answer_search(request),
            _ => panic!("unexpected {method} {path}"),
        }
    }
}

impl FakeJira {
    fn all_fields(&self) -> Value {
        let mut fields = vec![
            json!({ "id": "summary", "name": "Summary" }),
            json!({ "id": "parent", "name": "Parent" }),
        ];
        if self.has_sprint_field {
            fields.push(json!({
                "id": SPRINT_FIELD, "name": "Sprint",
                "schema": { "custom": "com.pyxis.greenhopper.jira:gh-sprint" },
            }));
        }
        fields.extend(self.custom_fields.iter().map(|(id, name, kind)| {
            let mut field = json!({ "id": id, "name": name, "schema": schema(kind) });
            if self.flag == Some(*id) {
                field["untranslatedName"] = "Flagged".into();
            }
            if self.fields_of_project.contains(id) {
                let project = json!({ "id": PROJECT.to_string() });
                field["scope"] = json!({ "type": "PROJECT", "project": project });
            }
            field
        }));
        fields.into()
    }

    /// Adds everything about the fields that the request has asked for.
    fn describe_fields(&self, expands: impl Fn(&str) -> bool, answer: &mut Value) {
        let describe = |describe: &dyn Fn(&str, Value) -> Value| -> Value {
            let fields = self
                .custom_fields
                .iter()
                .map(|(id, name, kind)| ((*id).to_owned(), describe(name, schema(kind))));
            Value::Object(fields.collect())
        };
        if expands("names") {
            answer["names"] = describe(&|name, _| name.into());
        }
        if expands("schema") {
            answer["schema"] = describe(&|_, schema| schema);
        }
        if expands("editmeta") {
            let fields = describe(&|name, schema| {
                let options = json!([{ "id": "1", "value": "Option 1" }]);
                json!({
                    "name": name, "schema": schema, "required": false,
                    "operations": ["add", "set", "remove"], "allowedValues": options,
                })
            });
            answer["editmeta"] = json!({ "fields": fields });
            if let (Some(flag), [_, ..]) = (self.flag, &self.flag_options[..]) {
                let options = self.flag_options.iter();
                answer["editmeta"]["fields"][flag]["allowedValues"] = options
                    .map(|(id, name)| json!({ "id": id, "value": name }))
                    .collect();
            }
            if let (Some(flag), Some((name, value))) = (self.flag, &self.flag_meta) {
                answer["editmeta"]["fields"][flag][name] = value.clone();
            }
            if let Some(is_required) = self.needs_reporter {
                answer["editmeta"]["fields"]["reporter"] = json!({
                    "name": "Reporter", "schema": { "type": "user", "system": "reporter" },
                    "required": is_required, "operations": ["set"],
                });
            }
        }
    }
}

fn schema(kind: &str) -> Value {
    if kind == "resolution" {
        return json!({ "type": kind, "system": kind });
    }
    json!({ "type": "any", "custom": format!("{CUSTOM}{kind}") })
}

fn param<'a>(request: &'a Request, name: &str) -> Option<Cow<'a, str>> {
    request
        .url
        .query_pairs()
        .find(|(key, _)| key == name)
        .map(|(_, value)| value)
}

fn expands(request: &Request, field: &str) -> bool {
    param(request, "expand").is_some_and(|fields| fields.split(',').any(|name| name == field))
}

fn ok(body: Value) -> ResponseTemplate {
    ResponseTemplate::new(200).set_body_json(body)
}

fn page(values: Value) -> ResponseTemplate {
    ok(json!({ "values": values, "isLast": true }))
}

fn refused(message: &str) -> ResponseTemplate {
    ResponseTemplate::new(400).set_body_json(json!({ "errorMessages": [message], "errors": {} }))
}

fn user(id: &str) -> Value {
    let name = if id == ME {
        "Demo Person"
    } else {
        "Sam Potter"
    };
    json!({
        "accountId": id, "displayName": name, "active": true, "accountType": "atlassian",
        "avatarUrls": { "48x48": format!("https://pictures.example/{id}") },
    })
}

fn status_json(id: &str) -> Value {
    let (_, name, category) = STATUSES.iter().find(|status| status.0 == id).unwrap();
    json!({ "id": id, "name": name, "statusCategory": { "key": category } })
}

pub struct Setup {
    jira: Arc<Mutex<FakeJira>>,
    server: MockServer,
    folder: TempDir,
}

impl Setup {
    /// How many requests Jira has got.
    pub async fn requests(&self) -> usize {
        self.server.received_requests().await.unwrap().len()
    }

    pub async fn new(jira: FakeJira) -> Self {
        let jira = Arc::new(Mutex::new(jira));
        let server = MockServer::start().await;
        let answering = jira.clone();
        Mock::given(any())
            .respond_with(move |request: &Request| answering.lock().unwrap().answer(request))
            .mount(&server)
            .await;
        Self {
            jira,
            server,
            folder: TempDir::new().unwrap(),
        }
    }

    pub async fn with_issues(issues: Vec<FakeIssue>) -> Self {
        Self::new(FakeJira {
            issues,
            ..Default::default()
        })
        .await
    }

    pub fn database(&self) -> PathBuf {
        self.folder.path().join("fettle.db")
    }

    pub fn store(&self) -> Store {
        Store::open(&self.database()).unwrap()
    }

    pub fn folder(&self) -> &Path {
        self.folder.path()
    }

    /// Nobody is logged in there yet.
    pub fn logins(&self) -> Logins<TestVault> {
        logins(self.folder(), &TestVault::default())
    }

    /// For rows that only an older version of Fettle would write.
    pub fn connection(&self) -> Connection {
        Connection::open(self.database()).unwrap()
    }

    pub fn syncer(&self) -> Syncer {
        let credentials = Credentials {
            site: self.site(),
            email: "demo@example.com".into(),
            token: "demo-token".into(),
            token_expires: None,
        };
        Syncer::new(&credentials, self.store()).unwrap()
    }

    pub async fn requests_to(&self, path: &str) -> usize {
        self.server
            .received_requests()
            .await
            .unwrap()
            .iter()
            .filter(|request| request.url.path() == path)
            .count()
    }

    pub fn site(&self) -> String {
        self.server.uri()
    }

    pub fn jira(&self) -> MutexGuard<'_, FakeJira> {
        self.jira.lock().unwrap()
    }

    /// Changes something in Jira between two syncs.
    pub fn change(&self, change: impl FnOnce(&mut FakeJira)) {
        let mut jira = self.jira();
        for issue in &mut jira.issues {
            issue.changed = false;
        }
        jira.full_searches.clear();
        jira.loaded.clear();
        jira.filter_searches.clear();
        change(&mut jira);
    }

    pub fn saved(&self) -> Vec<Issue> {
        let mut issues = self.store().issues().unwrap();
        issues.sort_by(|a, b| a.id.cmp(&b.id));
        issues
    }

    pub fn saved_ids(&self) -> Vec<String> {
        self.saved().into_iter().map(|issue| issue.id).collect()
    }

    pub fn details(&self, id: &str) -> IssueDetails {
        self.store().issue(id).unwrap().unwrap()
    }
}

pub fn mine(id: u64) -> FakeIssue {
    FakeIssue {
        id,
        summary: "Kettle does not whistle",
        status: "1".into(),
        assignee: Some(ME.into()),
        sprint: None,
        project: PROJECT,
        fields: json!({}),
        comments: Vec::new(),
        history: Vec::new(),
        is_watched: false,
        changed: false,
        version: 0,
    }
}

pub fn status(id: &str) -> Status {
    let (_, name, category) = STATUSES.iter().find(|status| status.0 == id).unwrap();
    Status {
        id: id.into(),
        name: (*name).into(),
        category: match *category {
            "new" => StatusCategory::ToDo,
            "done" => StatusCategory::Done,
            _ => StatusCategory::InProgress,
        },
    }
}

pub fn me() -> Person {
    Person {
        id: ME.into(),
        name: "Demo Person".into(),
        picture: None,
    }
}

pub fn sam() -> Person {
    Person {
        id: SAM.into(),
        name: "Sam Potter".into(),
        picture: None,
    }
}
