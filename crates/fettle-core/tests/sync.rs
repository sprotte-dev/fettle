//! Syncs with a simulated Jira whose issues change between the syncs.

use std::sync::{Arc, Mutex};

use fettle_core::{
    credentials::Credentials,
    issue::Issue,
    jira::JiraError,
    store::Store,
    sync::{SyncError, Syncer},
};
use serde_json::{Value, json};
use tempfile::TempDir;
use wiremock::{Mock, MockServer, Request, ResponseTemplate, matchers::any};

const SPRINT_FIELD: &str = "customfield_10020";

#[derive(Clone)]
struct FakeIssue {
    id: u64,
    summary: &'static str,
    is_mine: bool,
    sprint: Option<u64>,
    /// Whether a search for recent changes finds it.
    changed: bool,
}

#[derive(Default)]
struct FakeJira {
    issues: Vec<FakeIssue>,
    active_sprints: Vec<u64>,
    has_sprint_field: bool,
    fails_after_login: bool,
    /// The JQL of every search that loaded full issues.
    full_searches: Vec<String>,
}

impl FakeJira {
    fn answer(&mut self, request: &Request) -> ResponseTemplate {
        let query = |name: &str| {
            let mut pairs = request.url.query_pairs();
            pairs
                .find(|(key, _)| key == name)
                .map(|(_, value)| value.into_owned())
        };
        let body = match request.url.path() {
            "/rest/api/3/myself" => json!({ "accountId": "demo" }),
            _ if self.fails_after_login => return ResponseTemplate::new(503),
            "/rest/api/3/field" if self.has_sprint_field => json!([
                { "id": "summary" },
                { "id": SPRINT_FIELD, "schema": { "custom": "com.pyxis.greenhopper.jira:gh-sprint" } },
            ]),
            "/rest/api/3/field" => json!([{ "id": "summary" }]),
            _ => self.search(&query("jql").unwrap(), &query("fields").unwrap()),
        };
        ResponseTemplate::new(200).set_body_json(body)
    }

    fn search(&mut self, jql: &str, fields: &str) -> Value {
        assert!(self.has_sprint_field || !jql.contains("sprint"), "{jql}");
        let is_active =
            |sprint: Option<u64>| sprint.is_some_and(|id| self.active_sprints.contains(&id));
        let matches = |issue: &&FakeIssue| {
            if let Some(ids) = jql.strip_prefix("id in (") {
                let mut ids = ids.trim_end_matches(')').split(',');
                return ids.any(|id| id == issue.id.to_string());
            }
            let in_scope = if jql.contains("openSprints()") {
                issue.is_mine && is_active(issue.sprint)
            } else {
                let asked_for = |id: u64| jql.contains(&format!("sprint in ({id})"));
                let by_sprint = is_active(issue.sprint) && issue.sprint.is_some_and(asked_for);
                (jql.contains("assignee = currentUser()") && issue.is_mine) || by_sprint
            };
            in_scope && (issue.changed || !jql.contains("updated >= -"))
        };
        let found: Vec<Value> = self
            .issues
            .iter()
            .filter(matches)
            .map(|issue| match fields {
                "id" => json!({ "id": issue.id.to_string() }),
                SPRINT_FIELD => json!({ "fields": { SPRINT_FIELD: [
                    { "id": issue.sprint, "state": "active" },
                    { "id": 1, "state": "closed" },
                ] } }),
                _ => json!({ "id": issue.id.to_string(), "key": format!("DEMO-{}", issue.id), "fields": {
                    "summary": issue.summary,
                    "status": { "name": "To Do", "statusCategory": { "key": "new" } },
                    "updated": "2026-12-01T10:00:00.000+0100",
                } }),
            })
            .collect();
        if fields.contains("summary") {
            self.full_searches.push(jql.to_owned());
        }
        json!({ "issues": found, "isLast": true })
    }
}

/// A simulated Jira and a temporary database.
struct Setup {
    jira: Arc<Mutex<FakeJira>>,
    server: MockServer,
    folder: TempDir,
}

impl Setup {
    async fn new(jira: FakeJira) -> Self {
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

    async fn with_issues(issues: Vec<FakeIssue>) -> Self {
        Self::new(FakeJira {
            issues,
            ..Default::default()
        })
        .await
    }

    fn store(&self) -> Store {
        Store::open(&self.folder.path().join("fettle.db")).unwrap()
    }

    fn syncer(&self, email: &str) -> Syncer {
        let credentials = Credentials {
            site: self.server.uri(),
            email: email.into(),
            token: "demo-token".into(),
        };
        Syncer::new(&credentials, self.store()).unwrap()
    }

    /// Changes something in Jira between two syncs.
    fn change(&self, change: impl FnOnce(&mut FakeJira)) {
        let mut jira = self.jira.lock().unwrap();
        for issue in &mut jira.issues {
            issue.changed = false;
        }
        jira.full_searches.clear();
        change(&mut jira);
    }

    fn saved(&self) -> Vec<Issue> {
        let mut issues = self.store().issues().unwrap();
        issues.sort_by(|a, b| a.id.cmp(&b.id));
        issues
    }

    fn saved_ids(&self) -> Vec<String> {
        self.saved().into_iter().map(|issue| issue.id).collect()
    }
}

fn mine(id: u64) -> FakeIssue {
    FakeIssue {
        id,
        summary: "Kettle does not whistle",
        is_mine: true,
        sprint: None,
        changed: false,
    }
}

fn someone_elses(id: u64, sprint: u64) -> FakeIssue {
    FakeIssue {
        is_mine: false,
        sprint: Some(sprint),
        ..mine(id)
    }
}

#[tokio::test]
async fn loads_only_changed_issues_after_the_first_sync() {
    let setup = Setup::with_issues(vec![mine(1), mine(2)]).await;
    let mut syncer = setup.syncer("demo@example.com");
    assert!(syncer.sync().await.unwrap());

    setup.change(|jira| {
        jira.issues[1].summary = "Order more tea";
        jira.issues[1].changed = true;
    });
    assert!(syncer.sync().await.unwrap());

    assert_eq!(setup.saved()[1].summary, "Order more tea");
    assert_eq!(
        setup.jira.lock().unwrap().full_searches,
        ["assignee = currentUser() AND updated >= -5m"]
    );
    assert!(!syncer.sync().await.unwrap());
}

#[tokio::test]
async fn removes_deleted_and_reassigned_issues() {
    let setup = Setup::with_issues(vec![mine(1), mine(2), mine(3)]).await;
    let mut syncer = setup.syncer("demo@example.com");
    syncer.sync().await.unwrap();

    setup.change(|jira| {
        jira.issues[1].is_mine = false;
        jira.issues.remove(0);
    });

    assert!(syncer.sync().await.unwrap());
    assert_eq!(setup.saved_ids(), ["3"]);
}

#[tokio::test]
async fn follows_the_current_sprint_from_start_to_end() {
    let setup = Setup::new(FakeJira {
        issues: vec![
            FakeIssue {
                sprint: Some(7),
                ..mine(1)
            },
            someone_elses(2, 7),
            // Another team's sprint, without an issue of the user.
            someone_elses(3, 8),
        ],
        active_sprints: vec![8],
        has_sprint_field: true,
        ..Default::default()
    })
    .await;
    let mut syncer = setup.syncer("demo@example.com");
    syncer.sync().await.unwrap();
    assert_eq!(setup.saved_ids(), ["1"]);
    assert!(!setup.saved()[0].in_sprint);

    setup.change(|jira| jira.active_sprints.push(7));
    assert!(syncer.sync().await.unwrap());
    let flags: Vec<_> = setup
        .saved()
        .into_iter()
        .map(|issue| (issue.id, issue.is_mine, issue.in_sprint))
        .collect();
    assert_eq!(flags, [("1".into(), true, true), ("2".into(), false, true)]);

    setup.change(|jira| jira.active_sprints = vec![8]);
    assert!(syncer.sync().await.unwrap());
    assert_eq!(setup.saved_ids(), ["1"]);
    assert!(!setup.saved()[0].in_sprint);
}

#[tokio::test]
async fn starts_over_for_another_account() {
    let setup = Setup::with_issues(vec![mine(1)]).await;
    setup.syncer("demo@example.com").sync().await.unwrap();

    setup.change(|jira| jira.issues = vec![mine(1), mine(2)]);
    setup.syncer("other@example.com").sync().await.unwrap();

    assert_eq!(
        setup.jira.lock().unwrap().full_searches,
        ["assignee = currentUser()"]
    );
    assert_eq!(setup.saved_ids(), ["1", "2"]);
}

#[tokio::test]
async fn a_failed_sync_changes_nothing() {
    let setup = Setup::with_issues(vec![mine(1)]).await;
    let mut syncer = setup.syncer("demo@example.com");
    syncer.sync().await.unwrap();
    let last_sync = syncer.last_sync().unwrap();

    setup.change(|jira| {
        jira.issues.clear();
        jira.fails_after_login = true;
    });
    let error = syncer.sync().await.unwrap_err();

    assert!(matches!(
        error,
        SyncError::Jira(JiraError::RequestFailed { status: 503, .. })
    ));
    assert_eq!(setup.saved_ids(), ["1"]);
    assert_eq!(syncer.last_sync().unwrap(), last_sync);
}
