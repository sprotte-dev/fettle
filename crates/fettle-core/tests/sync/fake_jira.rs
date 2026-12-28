//! A simulated Jira whose issues change between the syncs, and a temporary database.

use std::sync::{Arc, Mutex, MutexGuard};

use fettle_core::{
    credentials::Credentials,
    issue::{Issue, IssueDetails, Person, Status, StatusCategory},
    store::Store,
    sync::Syncer,
};
use serde_json::{Value, json};
use tempfile::TempDir;
use wiremock::{Mock, MockServer, Request, ResponseTemplate, matchers::any};

const SPRINT_FIELD: &str = "customfield_10020";
const TIME: &str = "2026-12-01T10:00:00.000+0100";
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
    /// Every other field, as Jira sends it.
    pub fields: Value,
    /// The JSON Jira received for every comment.
    pub comments: Vec<Value>,
    /// Whether a search for recent changes finds it.
    pub changed: bool,
}

#[derive(Default)]
pub struct FakeJira {
    /// The ID of the user who is logged in, or `None` for `ME`.
    pub user: Option<&'static str>,
    pub issues: Vec<FakeIssue>,
    pub active_sprints: Vec<u64>,
    pub has_sprint_field: bool,
    pub fails_after_login: bool,
    pub fails_to_search: bool,
    /// Changes arrive, but Fettle does not learn about it.
    pub loses_responses: bool,
    /// An issue that Jira cannot show or change because of an error of its own.
    pub breaks_at: Option<u64>,
    /// A status that no issue can get.
    pub forbidden_status: Option<&'static str>,
    /// Why Jira refuses every change.
    pub refusal: Option<&'static str>,
    /// What the search still answers with, except for issues that have to be up to date.
    pub outdated: Option<Vec<FakeIssue>>,
    /// The JQL of every search that loaded full issues.
    pub full_searches: Vec<String>,
}

impl FakeJira {
    fn answer(&mut self, request: &Request) -> ResponseTemplate {
        let path = request.url.path().trim_start_matches("/rest/api/3/");
        if path == "myself" {
            return ok(user(self.user.unwrap_or(ME)));
        }
        if self.fails_after_login {
            return ResponseTemplate::new(503);
        }
        if let Some(path) = path.strip_prefix("issue/") {
            let (id, what) = path.split_once('/').unwrap_or((path, ""));
            let method = request.method.as_str();
            let body = serde_json::from_slice(&request.body).unwrap_or_default();
            return self.answer_issue(id, method, what, body);
        }
        match path {
            "field" if self.has_sprint_field => ok(json!([
                { "id": "summary" },
                { "id": SPRINT_FIELD, "schema": { "custom": "com.pyxis.greenhopper.jira:gh-sprint" } },
            ])),
            "field" => ok(json!([{ "id": "summary" }])),
            "user/assignable/search" => ok(json!([user(SAM), user(ME), {
                "accountId": "bot", "displayName": "Bot", "active": true, "accountType": "app",
            }])),
            _ if self.fails_to_search => ResponseTemplate::new(503),
            _ => ok(self.search(request)),
        }
    }

    fn answer_issue(
        &mut self,
        id: &str,
        method: &str,
        what: &str,
        body: Value,
    ) -> ResponseTemplate {
        let Some(issue) = self.issues.iter_mut().find(|i| i.id.to_string() == id) else {
            return ResponseTemplate::new(404)
                .set_body_json(json!({ "errorMessages": ["Issue does not exist"], "errors": {} }));
        };
        if self.breaks_at == Some(issue.id) {
            return ResponseTemplate::new(500);
        }
        if method == "GET" {
            let mut body = if what == "comment" {
                comments(issue)
            } else {
                full(issue)
            };
            if let Some(transitions) = body["transitions"].as_array_mut() {
                transitions.retain(|way| way["to"]["id"].as_str() != self.forbidden_status);
            }
            return ok(body);
        }
        if let Some(refusal) = self.refusal {
            return ResponseTemplate::new(400)
                .set_body_json(json!({ "errorMessages": [], "errors": { "field": refusal } }));
        }
        let mut answer = ResponseTemplate::new(204);
        match what {
            // The transitions have the ID of their status with a "t" in front.
            "transitions" => {
                let transition = body["transition"]["id"].as_str().unwrap();
                issue.status = transition.trim_start_matches('t').into();
            }
            "assignee" => issue.assignee = body["accountId"].as_str().map(str::to_owned),
            "comment" => {
                issue.comments.push(body);
                let comment = comments(issue)["comments"]
                    .as_array()
                    .unwrap()
                    .last()
                    .cloned();
                answer = ResponseTemplate::new(201).set_body_json(comment);
            }
            "" => {
                let fields = issue.fields.as_object_mut().unwrap();
                fields.extend(body["fields"].as_object().cloned().unwrap_or_default());
                // Fettle sends only the ID, Jira answers with the rest.
                if let Some(priority) = fields.get_mut("priority") {
                    priority["name"] = "High".into();
                }
                if let Some(parent) = fields.get_mut("parent") {
                    parent["key"] = format!("DEMO-{}", parent["id"].as_str().unwrap()).into();
                    parent["fields"] = json!({ "summary": "Kettle does not whistle" });
                }
                for change in body["update"]["labels"].as_array().into_iter().flatten() {
                    let labels = fields.entry("labels").or_insert(json!([]));
                    let labels = labels.as_array_mut().unwrap();
                    labels.retain(|label| *label != change["remove"]);
                    labels.extend(change.get("add").cloned());
                }
            }
            _ => panic!("unexpected change of {what}"),
        }
        issue.changed = true;
        if self.loses_responses {
            ResponseTemplate::new(504)
        } else {
            answer
        }
    }

    fn search(&mut self, request: &Request) -> Value {
        let query = |name: &str| -> Vec<String> {
            let pairs = request.url.query_pairs();
            pairs
                .filter(|(key, _)| key == name)
                .map(|(_, value)| value.into_owned())
                .collect()
        };
        let (jql, fields) = (&query("jql")[0], &query("fields")[0]);
        let reconciled = query("reconcileIssues");
        assert!(self.has_sprint_field || !jql.contains("sprint"), "{jql}");
        let is_active =
            |sprint: Option<u64>| sprint.is_some_and(|id| self.active_sprints.contains(&id));
        let matches = |issue: &&FakeIssue| {
            if let Some(ids) = jql.strip_prefix("id in (") {
                let mut ids = ids.trim_end_matches(')').split(',');
                return ids.any(|id| id == issue.id.to_string());
            }
            let is_mine = issue.assignee.as_deref() == Some(ME);
            let in_scope = if jql.contains("openSprints()") {
                is_mine && is_active(issue.sprint)
            } else {
                let asked_for = |id: u64| jql.contains(&format!("sprint in ({id})"));
                let by_sprint = is_active(issue.sprint) && issue.sprint.is_some_and(asked_for);
                (jql.contains("assignee = currentUser()") && is_mine) || by_sprint
            };
            in_scope && (issue.changed || !jql.contains("updated >= -"))
        };
        let is_outdated = |issue: &&FakeIssue| {
            self.outdated.is_some() && !reconciled.contains(&issue.id.to_string())
        };
        let outdated = self.outdated.iter().flatten().filter(is_outdated);
        let current = self.issues.iter().filter(|issue| !is_outdated(issue));
        let found: Vec<Value> = outdated
            .chain(current)
            .filter(matches)
            .map(|issue| match fields.as_str() {
                "id" => json!({ "id": issue.id.to_string() }),
                SPRINT_FIELD => json!({ "fields": { SPRINT_FIELD: [
                    { "id": issue.sprint, "state": "active" },
                    { "id": 1, "state": "closed" },
                ] } }),
                _ => full(issue),
            })
            .collect();
        if fields.contains("summary") {
            self.full_searches.push(jql.clone());
        }
        json!({ "issues": found, "isLast": true })
    }
}

fn ok(body: Value) -> ResponseTemplate {
    ResponseTemplate::new(200).set_body_json(body)
}

fn user(id: &str) -> Value {
    let name = if id == ME {
        "Demo Person"
    } else {
        "Sam Potter"
    };
    json!({ "accountId": id, "displayName": name, "active": true, "accountType": "atlassian" })
}

fn status_json(id: &str) -> Value {
    let (_, name, category) = STATUSES.iter().find(|status| status.0 == id).unwrap();
    json!({ "id": id, "name": name, "statusCategory": { "key": category } })
}

fn full(issue: &FakeIssue) -> Value {
    let transitions: Vec<_> = STATUSES
        .iter()
        .map(|(id, ..)| json!({ "id": format!("t{id}"), "to": status_json(id) }))
        .collect();
    let mut fields = json!({
        "summary": issue.summary,
        "status": status_json(&issue.status),
        "assignee": issue.assignee.as_deref().map(user),
        "updated": TIME,
        "comment": comments(issue),
    });
    let others = issue.fields.as_object().unwrap().clone();
    fields.as_object_mut().unwrap().extend(others);
    json!({
        "id": issue.id.to_string(),
        "key": format!("DEMO-{}", issue.id),
        "fields": fields,
        "transitions": transitions,
    })
}

fn comments(issue: &FakeIssue) -> Value {
    let comments: Vec<_> = issue
        .comments
        .iter()
        .enumerate()
        .map(|(index, comment)| {
            json!({
                "id": format!("c{index}"),
                "author": user(ME),
                "created": TIME,
                "body": comment["body"],
                "properties": comment["properties"],
            })
        })
        .collect();
    json!({ "total": comments.len(), "comments": comments })
}

pub struct Setup {
    jira: Arc<Mutex<FakeJira>>,
    server: MockServer,
    folder: TempDir,
}

impl Setup {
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

    pub fn store(&self) -> Store {
        Store::open(&self.folder.path().join("fettle.db")).unwrap()
    }

    pub fn syncer(&self) -> Syncer {
        let credentials = Credentials {
            site: self.server.uri(),
            email: "demo@example.com".into(),
            token: "demo-token".into(),
        };
        Syncer::new(&credentials, self.store()).unwrap()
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
        fields: json!({}),
        comments: Vec::new(),
        changed: false,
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
    }
}

pub fn sam() -> Person {
    Person {
        id: SAM.into(),
        name: "Sam Potter".into(),
    }
}
