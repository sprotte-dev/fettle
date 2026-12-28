use std::{
    collections::{BTreeMap, BTreeSet, HashMap},
    time::{Duration, Instant},
};

use jiff::{Timestamp, civil::Date};
use reqwest::{
    Client, Method, RequestBuilder, Response, StatusCode, Url,
    header::{HeaderMap, RETRY_AFTER},
    redirect::Policy,
};
use serde::{Deserialize, de::DeserializeOwned};
use serde_json::{Value, json};

use crate::{
    change::{Edit, LabelChange, document},
    credentials::Credentials,
    issue::{
        Comment, Fields, Issue, IssueDetails, Kind, Parent, Person, Priority, Project, Status,
        StatusCategory, Transition,
    },
};

const FIELDS: &str = "summary,status,priority,assignee,updated,description,comment,\
    issuetype,labels,parent,duedate,reporter,created,project";
const PAGE_SIZE: &str = "100";
const ID_PAGE_SIZE: &str = "5000";
const SPRINT_FIELD_TYPE: &str = "com.pyxis.greenhopper.jira:gh-sprint";
/// The property that marks comments from Fettle.
const COMMENT_MARK: &str = "dev.sprotte.fettle";
/// Jira's search catches up within seconds, this leaves plenty of room.
const SEARCH_DELAY: Duration = Duration::from_secs(10 * 60);
/// Jira does not accept more in one search.
const MAX_RECONCILED: usize = 50;
const TIMEOUT: Duration = Duration::from_secs(30);

/// Everything that can go wrong when talking to Jira. The messages are written for the user.
#[derive(Debug, thiserror::Error)]
pub enum JiraError {
    #[error(
        "\"{0}\" is not a Jira Cloud site. Use an address like https://your-site.atlassian.net."
    )]
    InvalidSite(String),
    #[error("Jira rejected the login. Check your email and API token.")]
    LoginRejected,
    #[error("No Jira site found at {0}. Check the site address.")]
    SiteNotFound(String),
    #[error("Jira is limiting requests. {}", retry_hint(*.retry_after))]
    RateLimited { retry_after: Option<Duration> },
    #[error("Jira could not process the request (HTTP {status}). {message}")]
    RequestFailed { status: u16, message: String },
    #[error("Could not reach {host}. Check your internet connection and the site address.")]
    Unreachable {
        host: String,
        source: reqwest::Error,
    },
    #[error("Jira took too long to respond. Try again in a moment.")]
    TimedOut(#[source] reqwest::Error),
    #[error("Jira did not send the complete list of issues. Try again in a moment.")]
    IncompleteResults,
    #[error("Jira sent a response Fettle does not understand: {0}")]
    UnexpectedResponse(#[from] serde_json::Error),
}

pub struct JiraClient {
    http: Client,
    site: Url,
    email: String,
    token: String,
    /// The issues Fettle has changed lately, latest last.
    changed: Vec<(String, Instant)>,
}

impl JiraClient {
    /// The site may leave out `https://` and may be a link to any page of the site.
    pub fn new(credentials: &Credentials) -> Result<Self, JiraError> {
        Ok(Self {
            http: Client::builder()
                .timeout(TIMEOUT)
                // A redirect would drop the login and look like a wrong token.
                .redirect(Policy::none())
                .build()
                .expect("the HTTP client settings are valid"),
            site: parse_site(&credentials.site)?,
            email: credentials.email.clone(),
            token: credentials.token.clone(),
            changed: Vec::new(),
        })
    }

    /// Loads all issues that match the JQL query.
    pub async fn issues(&self, jql: &str) -> Result<Vec<IssueDetails>, JiraError> {
        let issues: Vec<RawIssue> = self.search(jql, FIELDS, PAGE_SIZE).await?;
        Ok(issues.into_iter().map(IssueDetails::from).collect())
    }

    /// Loads only the IDs of all matching issues. Jira sends thousands of them at once.
    pub async fn issue_ids(&self, jql: &str) -> Result<Vec<String>, JiraError> {
        let issues: Vec<RawId> = self.search(jql, "id", ID_PAGE_SIZE).await?;
        Ok(issues.into_iter().map(|issue| issue.id).collect())
    }

    /// The field that holds the sprints of an issue. Its ID differs between sites, and sites
    /// without Jira Software do not have it.
    pub async fn sprint_field(&self) -> Result<Option<String>, JiraError> {
        let fields: Vec<RawField> = self.send(self.get("/rest/api/3/field")).await?;
        Ok(fields
            .into_iter()
            .find(|field| field.schema.custom.as_deref() == Some(SPRINT_FIELD_TYPE))
            .map(|field| field.id))
    }

    /// The running sprints that contain at least one issue matching the JQL query.
    pub async fn active_sprints(
        &self,
        jql: &str,
        sprint_field: &str,
    ) -> Result<BTreeSet<u64>, JiraError> {
        let jql = format!("({jql}) AND sprint in openSprints()");
        let issues: Vec<RawSprints> = self.search(&jql, sprint_field, PAGE_SIZE).await?;
        Ok(issues
            .into_iter()
            .flat_map(|issue| issue.fields.into_values().flatten().flatten())
            .filter(|sprint| sprint.state == "active")
            .map(|sprint| sprint.id)
            .collect())
    }

    async fn search<T: DeserializeOwned>(
        &self,
        jql: &str,
        fields: &str,
        page_size: &str,
    ) -> Result<Vec<T>, JiraError> {
        // Only an answer with full issues needs the allowed status changes.
        let expand = (fields == FIELDS).then_some("transitions");
        // The search can lag behind. Without this, a change would vanish again for a moment.
        let reconciled: Vec<_> = self
            .changed
            .iter()
            .rev()
            .filter(|(_, time)| time.elapsed() < SEARCH_DELAY)
            .take(MAX_RECONCILED)
            .map(|(id, _)| ("reconcileIssues", id))
            .collect();
        let mut issues = Vec::new();
        let mut page_token: Option<String> = None;
        loop {
            let request = self
                .get("/rest/api/3/search/jql")
                .query(&[("jql", jql), ("fields", fields), ("maxResults", page_size)])
                .query(&[("expand", expand), ("nextPageToken", page_token.as_deref())])
                .query(&reconciled);
            let page: SearchPage<T> = self.send(request).await?;
            issues.extend(page.issues);

            // A partial list must not pass as complete, because saving it removes the rest.
            match page.next_page_token {
                None if page.is_last == Some(false) => return Err(JiraError::IncompleteResults),
                None => return Ok(issues),
                next if next == page_token => return Err(JiraError::IncompleteResults),
                next => page_token = next,
            }
        }
    }

    /// The user this login belongs to. Fails when Jira does not accept the login. The search alone
    /// cannot tell, because it also answers anonymous requests.
    pub async fn current_user(&self) -> Result<Person, JiraError> {
        // Other websites and Wi-Fi login pages answer with success as well, but not with a user.
        let user: RawUser = self.send(self.get("/rest/api/3/myself")).await?;
        Ok(user.into())
    }

    /// Everyone who can work on issues of this project. Jira looks only at the first 1,000 users
    /// of the site.
    pub async fn assignable_people(&self, project: &str) -> Result<Vec<Person>, JiraError> {
        let request = self
            .get("/rest/api/3/user/assignable/search")
            .query(&[("project", project), ("maxResults", "1000")]);
        let users: Vec<RawUser> = self.send(request).await?;
        Ok(users
            .into_iter()
            // The others are apps and customers of a help desk.
            .filter(|user| user.active && user.account_type == "atlassian")
            .map(Person::from)
            .collect())
    }

    /// One issue as it is right now. Unlike the search, this never lags behind.
    pub async fn issue(&self, id: &str) -> Result<IssueDetails, JiraError> {
        let request = self
            .get(&format!("/rest/api/3/issue/{id}"))
            .query(&[("fields", FIELDS), ("expand", "transitions")]);
        let issue: RawIssue = self.send(request).await?;
        Ok(issue.into())
    }

    pub async fn change_status(
        &mut self,
        issue_id: &str,
        transition_id: &str,
    ) -> Result<(), JiraError> {
        let body = json!({ "transition": { "id": transition_id } });
        self.change(Method::POST, issue_id, "/transitions", &body)
            .await?;
        Ok(())
    }

    pub async fn assign(
        &mut self,
        issue_id: &str,
        assignee: Option<&Person>,
    ) -> Result<(), JiraError> {
        let body = json!({ "accountId": assignee.map(|person| &person.id) });
        self.change(Method::PUT, issue_id, "/assignee", &body)
            .await?;
        Ok(())
    }

    /// Changes one of the fields that Jira edits directly. The status, the assignee and comments
    /// have requests of their own.
    pub(crate) async fn edit(&mut self, issue_id: &str, edit: &Edit) -> Result<(), JiraError> {
        let body = match edit {
            Edit::Summary(summary) => json!({ "fields": { "summary": summary } }),
            Edit::Description(text) => json!({ "fields": { "description": text } }),
            Edit::Priority(priority) => {
                json!({ "fields": { "priority": by_id(priority, |p| &p.id) } })
            }
            Edit::Due(due) => json!({ "fields": { "duedate": due } }),
            Edit::Parent(parent) => json!({ "fields": { "parent": by_id(parent, |p| &p.id) } }),
            Edit::Labels(LabelChange { added, removed }) => {
                let add = added.iter().map(|label| json!({ "add": label }));
                let remove = removed.iter().map(|label| json!({ "remove": label }));
                json!({ "update": { "labels": add.chain(remove).collect::<Vec<_>>() } })
            }
            Edit::Status(_) | Edit::Assignee(_) | Edit::Comment(_) => {
                unreachable!("these have requests of their own")
            }
        };
        self.change(Method::PUT, issue_id, "", &body).await?;
        Ok(())
    }

    /// Adds a comment in plain text. `find_comment` finds it again by its mark.
    pub async fn add_comment(
        &mut self,
        issue_id: &str,
        text: &str,
        mark: &str,
    ) -> Result<Comment, JiraError> {
        let body = json!({
            "body": document(text),
            "properties": [{ "key": COMMENT_MARK, "value": { "id": mark } }],
        });
        let response = self
            .change(Method::POST, issue_id, "/comment", &body)
            .await?;
        let comment: RawComment = self.read(response).await?;
        Ok(comment.into())
    }

    /// Jira documents the properties for other requests only. If it stopped sending them, this
    /// would fail instead of missing the comment.
    pub async fn find_comment(
        &self,
        issue_id: &str,
        mark: &str,
    ) -> Result<Option<Comment>, JiraError> {
        let request = self
            .get(&format!("/rest/api/3/issue/{issue_id}/comment"))
            .query(&[
                ("orderBy", "-created"),
                ("maxResults", "100"),
                ("expand", "properties"),
            ]);
        let page: MarkedComments = self.send(request).await?;
        let has_mark = |comment: &MarkedComment| {
            comment
                .properties
                .iter()
                .any(|property| property.key == COMMENT_MARK && property.value["id"] == mark)
        };
        let found = page.comments.into_iter().find(has_mark);
        Ok(found.map(|marked| marked.comment.into()))
    }

    /// The address of the site, for links to its pages.
    pub(crate) fn site(&self) -> String {
        self.site.origin().ascii_serialization()
    }

    async fn change(
        &mut self,
        method: Method,
        issue_id: &str,
        what: &str,
        body: &Value,
    ) -> Result<Response, JiraError> {
        // Even a failed request may have changed the issue.
        self.changed.retain(|(id, _)| id != issue_id);
        self.changed.push((issue_id.to_owned(), Instant::now()));
        let request = self
            .request(method, &format!("/rest/api/3/issue/{issue_id}{what}"))
            .json(body);
        self.respond(request).await
    }

    fn get(&self, path: &str) -> RequestBuilder {
        self.request(Method::GET, path)
    }

    fn request(&self, method: Method, path: &str) -> RequestBuilder {
        let url = self.site.join(path).expect("API paths are valid");
        self.http
            .request(method, url)
            .basic_auth(&self.email, Some(&self.token))
    }

    async fn send<T: DeserializeOwned>(&self, request: RequestBuilder) -> Result<T, JiraError> {
        let response = self.respond(request).await?;
        self.read(response).await
    }

    async fn read<T: DeserializeOwned>(&self, response: Response) -> Result<T, JiraError> {
        let body = response.text().await.map_err(|e| self.network_error(e))?;
        Ok(serde_json::from_str(&body)?)
    }

    async fn respond(&self, request: RequestBuilder) -> Result<Response, JiraError> {
        let response = request.send().await.map_err(|e| self.network_error(e))?;
        let status = response.status();
        if status.is_success() {
            return Ok(response);
        }

        Err(match status {
            StatusCode::UNAUTHORIZED => JiraError::LoginRejected,
            StatusCode::TOO_MANY_REQUESTS => JiraError::RateLimited {
                retry_after: retry_after(response.headers()),
            },
            _ => match (reason(response).await, status) {
                // A site that exists explains what else it could not find.
                (None, StatusCode::NOT_FOUND) => JiraError::SiteNotFound(self.host()),
                (reason, _) => JiraError::RequestFailed {
                    status: status.as_u16(),
                    message: reason.unwrap_or_else(|| hint(status).to_owned()),
                },
            },
        })
    }

    fn network_error(&self, source: reqwest::Error) -> JiraError {
        if source.is_timeout() {
            JiraError::TimedOut(source)
        } else {
            JiraError::Unreachable {
                host: self.host(),
                source,
            }
        }
    }

    pub(crate) fn host(&self) -> String {
        self.site.host_str().unwrap_or_default().to_owned()
    }
}

fn parse_site(input: &str) -> Result<Url, JiraError> {
    let input = input.trim();
    let with_scheme = if input.contains("://") {
        input.to_owned()
    } else {
        format!("https://{input}")
    };

    let url = Url::parse(&with_scheme).map_err(|_| JiraError::InvalidSite(input.to_owned()))?;
    // The token goes to this address, so a misleading link or plain HTTP must not get through.
    // The exception is a simulated Jira on this Mac.
    let host = url.host_str().unwrap_or_default();
    let is_jira_cloud = url.scheme() == "https" && host.ends_with(".atlassian.net");
    let is_simulated = url.scheme() == "http" && matches!(host, "127.0.0.1" | "localhost");
    if !is_jira_cloud && !is_simulated {
        return Err(JiraError::InvalidSite(input.to_owned()));
    }
    Ok(url)
}

/// How Jira expects a value that is picked from a list.
fn by_id<T>(value: &Option<T>, id: impl Fn(&T) -> &String) -> Value {
    value
        .as_ref()
        .map_or(Value::Null, |value| json!({ "id": id(value) }))
}

fn retry_after(headers: &HeaderMap) -> Option<Duration> {
    let seconds = headers.get(RETRY_AFTER)?.to_str().ok()?.parse().ok()?;
    Some(Duration::from_secs(seconds))
}

fn retry_hint(retry_after: Option<Duration>) -> String {
    match retry_after {
        Some(wait) => format!("Try again in {} seconds.", wait.as_secs()),
        None => "Try again in a moment.".to_owned(),
    }
}

/// Jira explains most errors. Outages often return HTML instead.
async fn reason(response: Response) -> Option<String> {
    let body = response.text().await.ok()?;
    let ErrorBody {
        mut error_messages,
        errors,
    } = serde_json::from_str(&body).ok()?;
    error_messages.extend(errors.into_values());
    Some(error_messages.join(" ")).filter(|reason| !reason.is_empty())
}

fn hint(status: StatusCode) -> &'static str {
    if status.is_server_error() {
        "Try again in a moment."
    } else {
        "Check the site address and your Jira permissions."
    }
}

// The structs below mirror Jira's nested JSON.

/// One page of `/rest/api/3/search/jql`.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct SearchPage<T> {
    issues: Vec<T>,
    /// Missing on the last page.
    next_page_token: Option<String>,
    is_last: Option<bool>,
}

#[derive(Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
struct ErrorBody {
    error_messages: Vec<String>,
    /// Explanations for single fields.
    errors: BTreeMap<String, String>,
}

#[derive(Deserialize)]
struct RawIssue {
    id: String,
    key: String,
    fields: RawFields,
    #[serde(default)]
    transitions: Vec<RawTransition>,
}

#[derive(Deserialize)]
struct RawFields {
    summary: String,
    status: RawStatus,
    priority: Option<Priority>,
    assignee: Option<RawUser>,
    updated: Timestamp,
    issuetype: Option<RawKind>,
    #[serde(default)]
    labels: Vec<String>,
    parent: Option<RawParent>,
    duedate: Option<Date>,
    reporter: Option<RawUser>,
    created: Option<Timestamp>,
    project: Option<Project>,
    description: Option<Value>,
    #[serde(default)]
    comment: RawComments,
}

#[derive(Deserialize)]
struct RawKind {
    id: String,
    name: String,
    #[serde(default)]
    subtask: bool,
}

#[derive(Deserialize)]
struct RawParent {
    id: String,
    key: String,
    fields: RawParentFields,
}

#[derive(Deserialize)]
struct RawParentFields {
    summary: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct RawTransition {
    id: String,
    to: RawStatus,
    #[serde(default)]
    has_screen: bool,
}

/// One page of comments.
#[derive(Default, Deserialize)]
struct RawComments {
    comments: Vec<RawComment>,
    total: u32,
}

#[derive(Deserialize)]
struct RawComment {
    id: String,
    author: Option<Named>,
    created: Timestamp,
    body: Value,
}

#[derive(Deserialize)]
struct MarkedComments {
    comments: Vec<MarkedComment>,
}

#[derive(Deserialize)]
struct MarkedComment {
    #[serde(flatten)]
    comment: RawComment,
    properties: Vec<RawProperty>,
}

#[derive(Deserialize)]
struct RawProperty {
    key: String,
    value: Value,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct RawStatus {
    id: String,
    name: String,
    status_category: RawStatusCategory,
}

#[derive(Deserialize)]
struct RawStatusCategory {
    key: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct RawUser {
    account_id: String,
    display_name: String,
    #[serde(default)]
    active: bool,
    #[serde(default)]
    account_type: String,
}

#[derive(Deserialize)]
struct RawId {
    id: String,
}

#[derive(Deserialize)]
struct RawField {
    id: String,
    #[serde(default)]
    schema: RawFieldSchema,
}

#[derive(Default, Deserialize)]
struct RawFieldSchema {
    custom: Option<String>,
}

/// An issue with only its sprint field, whose name is not known in advance.
#[derive(Deserialize)]
struct RawSprints {
    fields: HashMap<String, Option<Vec<RawSprint>>>,
}

#[derive(Deserialize)]
struct RawSprint {
    id: u64,
    state: String,
}

#[derive(Deserialize)]
struct Named {
    #[serde(alias = "displayName")]
    name: String,
}

impl From<RawUser> for Person {
    fn from(raw: RawUser) -> Self {
        Self {
            id: raw.account_id,
            name: raw.display_name,
        }
    }
}

impl From<RawStatus> for Status {
    fn from(raw: RawStatus) -> Self {
        Self {
            id: raw.id,
            name: raw.name,
            category: StatusCategory::from_jira_key(&raw.status_category.key),
        }
    }
}

impl From<RawComment> for Comment {
    fn from(raw: RawComment) -> Self {
        Self {
            id: raw.id,
            author: raw.author.map(|author| author.name),
            created: raw.created,
            body: raw.body,
            is_waiting: false,
        }
    }
}

/// Different ways can lead to the same status. One that needs no input is the best.
fn transitions(raw: Vec<RawTransition>) -> Vec<Transition> {
    let mut transitions: Vec<Transition> = Vec::new();
    for raw in raw {
        let new = Transition {
            id: raw.id,
            to: raw.to.into(),
            needs_input: raw.has_screen,
            resolutions: Vec::new(),
        };
        match transitions
            .iter_mut()
            .find(|known| known.to.id == new.to.id)
        {
            Some(known) if known.needs_input => *known = new,
            Some(_) => {}
            None => transitions.push(new),
        }
    }
    transitions
}

/// `is_mine` and `in_sprint` depend on more than the issue itself, so the store fills them in.
impl From<RawIssue> for IssueDetails {
    fn from(raw: RawIssue) -> Self {
        let fields = raw.fields;
        Self {
            issue: Issue {
                id: raw.id,
                key: raw.key,
                summary: fields.summary,
                status: fields.status.into(),
                priority: fields.priority,
                assignee: fields.assignee.map(Person::from),
                updated: fields.updated,
                is_mine: false,
                in_sprint: false,
                fields: Fields {
                    kind: fields.issuetype.map(|kind| Kind {
                        id: kind.id,
                        name: kind.name,
                        is_subtask: kind.subtask,
                    }),
                    labels: fields.labels,
                    parent: fields.parent.map(|parent| Parent {
                        id: parent.id,
                        key: parent.key,
                        summary: parent.fields.summary,
                    }),
                    due: fields.duedate,
                    reporter: fields.reporter.map(Person::from),
                    created: fields.created,
                    project: fields.project,
                },
                is_complete: true,
            },
            details_from: Some(fields.updated),
            description: fields.description,
            transitions: Some(transitions(raw.transitions)),
            comment_count: fields.comment.total,
            comments: fields
                .comment
                .comments
                .into_iter()
                .map(Comment::from)
                .collect(),
        }
    }
}
