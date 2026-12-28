use std::{
    collections::BTreeMap,
    time::{Duration, Instant},
};

use reqwest::{
    Client, Method, RequestBuilder, Response, StatusCode, Url,
    header::{HeaderMap, RETRY_AFTER},
    redirect::Policy,
};
use serde::{Deserialize, de::DeserializeOwned};

use self::raw::{RawIssue, RawUser};
use crate::{
    credentials::Credentials,
    issue::{IssueDetails, Person},
};

pub(crate) mod board;
pub(crate) mod edit;
mod raw;
pub(crate) mod search;

/// What a list shows.
const LIST_FIELDS: [&str; 12] = [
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
    "created",
    "project",
];
/// What only the page of an issue shows.
const DETAIL_FIELDS: &str = "description,comment";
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
        let request = self.get("/rest/api/3/user/viewissue/search").query(&[
            ("issueKey", key),
            ("query", query),
            ("maxResults", "20"),
        ]);
        Ok(colleagues(self.send(request).await?))
    }

    /// One issue as it is right now. Unlike the search, this never lags behind.
    pub async fn issue(&self, id: &str) -> Result<IssueDetails, JiraError> {
        let request = self.get(&format!("/rest/api/3/issue/{id}")).query(&[
            ("fields", all_fields().as_str()),
            // Jira needs both to say what a status change requires.
            ("expand", "transitions,transitions.fields"),
        ]);
        let issue: RawIssue = self.send(request).await?;
        Ok(issue.with_details())
    }

    /// Like `issue`. `None` when it is gone or hidden from the user.
    pub async fn find_issue(&self, id: &str) -> Result<Option<IssueDetails>, JiraError> {
        unless_refused(self.issue(id).await)
    }

    /// The address of the site, for links to its pages.
    pub(crate) fn site(&self) -> String {
        self.site.origin().ascii_serialization()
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

/// Leaves out apps and the customers of a help desk.
fn colleagues(users: Vec<RawUser>) -> Vec<Person> {
    users
        .into_iter()
        .filter(|user| user.active && user.account_type == "atlassian")
        .map(Person::from)
        .collect()
}

fn all_fields() -> String {
    format!("{},{DETAIL_FIELDS}", LIST_FIELDS.join(","))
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

#[derive(Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
struct ErrorBody {
    error_messages: Vec<String>,
    /// Explanations for single fields.
    errors: BTreeMap<String, String>,
    /// What Jira Service Management sends instead.
    error_message: Option<String>,
}
