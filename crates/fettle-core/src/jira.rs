use std::{
    collections::{BTreeMap, HashMap, HashSet},
    slice,
    sync::{Arc, Mutex},
    time::{Duration, Instant},
};

use reqwest::{
    Client, Method, RequestBuilder, Response, StatusCode, Url,
    header::{HeaderMap, RETRY_AFTER},
    redirect::Policy,
};
use serde::{
    Deserialize,
    de::{DeserializeOwned, IgnoredAny},
};
use serde_json::json;

use self::{
    fields::FieldNames,
    raw::{RawCommentList, RawComments, RawIssue, RawUser},
};
use crate::{
    credentials::Credentials,
    issue::{Comment, IssueDetails, Person},
    log,
};

pub(crate) mod board;
pub(crate) mod create;
pub(crate) mod edit;
pub(crate) mod fields;
pub mod files;
pub(crate) mod filter;
pub(crate) mod history;
mod links;
mod raw;
pub(crate) mod releases;
pub(crate) mod search;
mod tabs;
#[cfg(test)]
mod tests;

/// Jira answers this many requests at once without slowing down.
pub(crate) const REQUESTS_AT_ONCE: usize = 4;

const LIST_FIELDS: [&str; 13] = [
    "summary",
    "status",
    "priority",
    "assignee",
    "updated",
    "issuetype",
    "labels",
    "parent",
    "duedate",
    "reporter",
    "creator",
    "created",
    "project",
];
/// How many comments two pages share. More that are deleted while Fettle loads them are unlikely.
const COMMENT_OVERLAP: usize = 10;
/// Jira does not accept the IDs of more comments in one request.
const COMMENTS_PER_REQUEST: usize = 1000;
/// Also what a team has added. The work log can be long, and Fettle does not show it.
const ALL_FIELDS: &str = "*all,-worklog";
const TIMEOUT: Duration = Duration::from_secs(30);
/// Why Jira limits requests, and the reason that only concerns changes to a single issue.
const LIMIT_REASON: &str = "RateLimit-Reason";
const ISSUE_LIMIT: &str = "jira-per-issue-on-write";
/// The longest part that a web address can have between two dots.
const LONGEST_NAME: usize = 63;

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
    #[error("Jira is limiting changes to this issue. {}", retry_hint(*.retry_after))]
    IssueLimited { retry_after: Option<Duration> },
    #[error("Jira could not process the request (HTTP {status}). {message}")]
    RequestFailed { status: u16, message: String },
    #[error("Could not reach {host}. Check your internet connection and the site address.")]
    Unreachable {
        host: String,
        source: reqwest::Error,
    },
    #[error("Jira took too long to respond. Try again in a moment.")]
    TimedOut(#[source] reqwest::Error),
    #[error("This filter was deleted, or it is not shared with you any more.")]
    FilterGone,
    #[error("Jira did not send a complete list. Try again in a moment.")]
    IncompleteResults,
    #[error("Jira did not confirm the change. Something in between may have answered instead.")]
    Unconfirmed,
    #[error("Attachments are turned off on this Jira site.")]
    AttachmentsOff,
    #[error("This Jira site only accepts files of up to {}.", file_limit(*.limit))]
    FileTooBig { limit: u64 },
    #[error("Jira sent no safe address for this file.")]
    NoSafeAddress,
    #[error("Jira sent a response Fettle does not understand: {0}")]
    UnexpectedResponse(#[from] serde_json::Error),
}

impl JiraError {
    /// Whether Jira has understood the request and does not want to fulfill it. Trying it again
    /// would not help.
    pub(crate) fn is_refusal(&self) -> bool {
        matches!(
            self,
            Self::RequestFailed {
                status: 400..=499,
                ..
            }
        )
    }

    /// Whether every other request would fail as well, or must not be sent.
    pub(crate) fn stops_everything(&self) -> bool {
        matches!(self, Self::LoginRejected | Self::RateLimited { .. })
    }
}

/// `None` when Jira refuses a request that Fettle can do without.
pub(crate) fn unless_refused<T>(result: Result<T, JiraError>) -> Result<Option<T>, JiraError> {
    match result {
        Ok(value) => Ok(Some(value)),
        Err(error) if error.is_refusal() => Ok(None),
        Err(error) => Err(error),
    }
}

#[derive(Clone)]
pub struct JiraClient {
    http: Client,
    site: Url,
    email: String,
    token: String,
    /// The issues Fettle has changed lately, latest last. Every clone knows the same ones.
    changed: Arc<Mutex<Vec<(String, Instant)>>>,
    /// The projects and types whose tabs Jira has told since the login.
    known_tabs: Arc<Mutex<HashSet<(String, String)>>>,
    /// What comments reply to, by ID, as far as Jira has told since the login. It never changes.
    known_parents: Arc<Mutex<HashMap<String, Option<String>>>>,
}

impl JiraClient {
    /// The site can be its name, its address or a link to any of its pages.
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
            changed: Arc::default(),
            known_tabs: Arc::default(),
            known_parents: Arc::default(),
        })
    }

    /// Whether the site exists. This sends no login. A site that answers only to some people exists
    /// as well.
    pub(crate) async fn find_site(&self) -> Result<(), JiraError> {
        // Not from the link of the user, which can contain a password.
        let url = format!("{}/rest/api/3/serverInfo", self.site());
        match self.send::<IgnoredAny>(self.http.get(url)).await {
            Ok(_)
            | Err(JiraError::LoginRejected | JiraError::RequestFailed { status: 403, .. }) => {
                Ok(())
            }
            Err(error) => Err(error),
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
        Ok(colleagues(self.send(request).await?))
    }

    /// People who can see the issue, by the beginning of their name or email address. Nobody when
    /// the user may not look for others.
    pub async fn find_people(&self, key: &str, query: &str) -> Result<Vec<Person>, JiraError> {
        self.search_people(("issueKey", key), query).await
    }

    /// The same for all issues of a project.
    pub async fn find_people_in_project(
        &self,
        project_key: &str,
        query: &str,
    ) -> Result<Vec<Person>, JiraError> {
        self.search_people(("projectKey", project_key), query).await
    }

    async fn search_people(
        &self,
        place: (&str, &str),
        query: &str,
    ) -> Result<Vec<Person>, JiraError> {
        let request = self.get("/rest/api/3/user/viewissue/search").query(&[
            place,
            ("query", query),
            ("maxResults", "20"),
        ]);
        Ok(colleagues(self.send(request).await?))
    }

    /// One issue as it is right now. Unlike the search, this never lags behind.
    pub async fn issue(&self, id: &str) -> Result<IssueDetails, JiraError> {
        let request = self.get(&format!("/rest/api/3/issue/{id}")).query(&[
            ("fields", ALL_FIELDS),
            // Jira needs both kinds of transitions to say what a status change requires.
            (
                "expand",
                "transitions,transitions.fields,names,schema,editmeta",
            ),
        ]);
        let DescribedIssue { issue, names } = self.send(request).await?;
        let mut issue = issue.with_details(&names);
        self.add_parents(slice::from_mut(&mut issue)).await?;
        Ok(issue)
    }

    /// Like `issue`. `None` when it is gone or hidden from the user.
    pub async fn find_issue(&self, id: &str) -> Result<Option<IssueDetails>, JiraError> {
        unless_refused(self.issue(id).await)
    }

    /// Adds which comments are replies. Jira leaves this out when it sends them with their issue.
    async fn add_parents(&self, issues: &mut [IssueDetails]) -> Result<(), JiraError> {
        let known = || self.known_parents.lock().expect("no earlier use panicked");
        let unknown: Vec<u64> = {
            let known = known();
            issues
                .iter()
                // A single comment has nothing to reply to.
                .filter(|details| details.comment_count > 1)
                .flat_map(|details| &details.comments)
                .filter(|comment| !known.contains_key(&comment.id))
                .filter_map(|comment| comment.id.parse().ok())
                .collect()
        };
        for ids in unknown.chunks(COMMENTS_PER_REQUEST) {
            let request = self
                .request(Method::POST, "/rest/api/3/comment/list")
                .json(&json!({ "ids": ids }));
            let list: RawCommentList = match self.send(request).await {
                Ok(list) => list,
                Err(
                    error @ (JiraError::LoginRejected
                    | JiraError::RateLimited { .. }
                    | JiraError::Unreachable { .. }),
                ) => return Err(error),
                // Comments also work without it, and nothing else may fail because of it.
                Err(_) => break,
            };
            let mut known = known();
            // Without those that someone has deleted meanwhile, Fettle would ask again every time.
            known.extend(ids.iter().map(|id| (id.to_string(), None)));
            let comments = list.values.into_iter().map(Comment::from);
            known.extend(comments.map(|comment| (comment.id, comment.parent_id)));
        }
        let known = known();
        for comment in issues.iter_mut().flat_map(|details| &mut details.comments) {
            comment.parent_id = known.get(&comment.id).cloned().flatten();
        }
        Ok(())
    }

    /// All comments of an issue, oldest first.
    pub(crate) async fn comments(&self, issue_id: &str) -> Result<Vec<Comment>, JiraError> {
        let mut comments = Vec::new();
        let mut known = HashSet::new();
        let mut start = 0;
        loop {
            let request = self
                .get(&format!("/rest/api/3/issue/{issue_id}/comment"))
                .query(&[("orderBy", "created"), ("maxResults", "100")])
                .query(&[("startAt", start)]);
            let page: RawComments = self.send(request).await?;
            let next = page.next_start(start);
            let new = page.comments.into_iter().map(Comment::from);
            comments.extend(new.filter(|comment| known.insert(comment.id.clone())));
            let Some(next) = next else {
                return Ok(comments);
            };
            start = next;
        }
    }

    /// The address of the site, for links to its pages. The login can have just its name.
    pub fn site(&self) -> String {
        self.site.origin().ascii_serialization()
    }

    /// The search can lag behind. It has to be up to date about these issues.
    fn note_change(&self, issue_id: &str) {
        let mut changed = self.changed.lock().expect("no earlier note panicked");
        changed.retain(|(id, _)| id != issue_id);
        if changed.len() == search::MAX_RECONCILED {
            changed.remove(0);
        }
        changed.push((issue_id.to_owned(), Instant::now()));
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
        let url = response.url().clone();
        let answer = match response.text().await {
            Ok(body) => serde_json::from_str(&body).map_err(JiraError::from),
            Err(error) => Err(self.network_error(error)),
        };
        answer.inspect_err(|error| log::unreadable(self.own(&url), error))
    }

    async fn respond(&self, request: RequestBuilder) -> Result<Response, JiraError> {
        let response = self.execute(request).await;
        self.check(response.map_err(|e| self.network_error(e))?)
            .await
    }

    /// Sends the request and logs how it went. Every request has to go through here.
    async fn execute(&self, request: RequestBuilder) -> reqwest::Result<Response> {
        let (http, request) = request.build_split();
        let request = request?;
        let (method, url) = (request.method().clone(), request.url().clone());
        let started = Instant::now();
        let result = http.execute(request).await;
        let status = result.as_ref().map(|response| response.status().as_u16());
        log::answered(
            &method,
            self.own(&url),
            started.elapsed(),
            status.map_err(Into::into),
        );
        result
    }

    /// The address if it belongs to the site of the user.
    fn own<'a>(&self, url: &'a Url) -> Option<&'a Url> {
        (url.origin() == self.site.origin()).then_some(url)
    }

    async fn check(&self, response: Response) -> Result<Response, JiraError> {
        let status = response.status();
        if status.is_success() {
            return Ok(response);
        }

        Err(match status {
            StatusCode::UNAUTHORIZED => JiraError::LoginRejected,
            StatusCode::REQUEST_TIMEOUT => {
                JiraError::TimedOut(response.error_for_status_ref().expect_err("HTTP 408"))
            }
            StatusCode::TOO_MANY_REQUESTS => {
                let headers = response.headers();
                let retry_after = retry_after(headers);
                if headers
                    .get(LIMIT_REASON)
                    .is_some_and(|reason| reason == ISSUE_LIMIT)
                {
                    JiraError::IssueLimited { retry_after }
                } else {
                    JiraError::RateLimited { retry_after }
                }
            }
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

#[derive(Deserialize)]
struct DescribedIssue {
    #[serde(flatten)]
    issue: RawIssue,
    #[serde(flatten)]
    names: FieldNames,
}

impl<T> RawComments<T> {
    fn next_start(&self, start: usize) -> Option<usize> {
        let end = start + self.comments.len();
        // When someone deletes a comment meanwhile, the next ones move up.
        (!self.comments.is_empty() && end < self.total as usize)
            .then(|| end.saturating_sub(COMMENT_OVERLAP).max(start + 1))
    }
}

/// Leaves out apps and the customers of a help desk.
fn colleagues(users: Vec<RawUser>) -> Vec<Person> {
    users
        .into_iter()
        .filter(|user| user.active && user.account_type == "atlassian")
        .map(Person::from)
        .collect()
}

fn parse_site(input: &str) -> Result<Url, JiraError> {
    let input = input.trim();
    let is_name = !input.is_empty()
        && input.len() <= LONGEST_NAME
        && input
            .chars()
            .all(|letter| letter.is_ascii_alphanumeric() || letter == '-');
    let with_scheme = if input.contains("://") {
        input.to_owned()
    } else if is_name {
        format!("https://{input}.atlassian.net")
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

fn file_limit(bytes: u64) -> String {
    if bytes.is_multiple_of(1_000_000) {
        format!("{} MB", bytes / 1_000_000)
    } else if bytes.is_multiple_of(1_000) {
        format!("{} kB", bytes / 1_000)
    } else if bytes == 1 {
        "1 byte".to_owned()
    } else {
        format!("{bytes} bytes")
    }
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
        error_message,
    } = serde_json::from_str(&body).ok()?;
    error_messages.extend(errors.into_values());
    error_messages.extend(error_message);
    Some(error_messages.join(" ")).filter(|reason| !reason.is_empty())
}

fn hint(status: StatusCode) -> &'static str {
    if status.is_server_error() {
        "Try again in a moment."
    } else {
        "Check the site address and your Jira permissions."
    }
}

#[derive(Deserialize)]
struct RawId {
    id: String,
}

#[derive(Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub(crate) struct ErrorBody {
    pub error_messages: Vec<String>,
    /// Explanations for single fields.
    pub errors: BTreeMap<String, String>,
    /// What Jira Service Management sends instead.
    error_message: Option<String>,
}
