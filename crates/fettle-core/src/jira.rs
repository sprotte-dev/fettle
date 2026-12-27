use std::{
    collections::{BTreeSet, HashMap},
    time::Duration,
};

use jiff::Timestamp;
use reqwest::{
    Client, RequestBuilder, Response, StatusCode, Url,
    header::{HeaderMap, RETRY_AFTER},
    redirect::Policy,
};
use serde::{Deserialize, de::DeserializeOwned};
use serde_json::Value;

use crate::{
    credentials::Credentials,
    issue::{Issue, IssueDetails, StatusCategory},
};

const FIELDS: &str = "summary,status,priority,assignee,updated,description";
const PAGE_SIZE: &str = "100";
const ID_PAGE_SIZE: &str = "5000";
const SPRINT_FIELD_TYPE: &str = "com.pyxis.greenhopper.jira:gh-sprint";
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
        let mut issues = Vec::new();
        let mut page_token: Option<String> = None;
        loop {
            let request = self
                .get("/rest/api/3/search/jql")
                .query(&[("jql", jql), ("fields", fields), ("maxResults", page_size)])
                .query(&[("nextPageToken", &page_token)]);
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

    /// Fails when Jira does not accept the login. The search alone cannot tell, because it also
    /// answers anonymous requests.
    pub async fn check_login(&self) -> Result<(), JiraError> {
        // Other websites and Wi-Fi login pages answer with success as well, but not with a user.
        self.send::<CurrentUser>(self.get("/rest/api/3/myself"))
            .await?;
        Ok(())
    }

    fn get(&self, path: &str) -> RequestBuilder {
        let url = self.site.join(path).expect("API paths are valid");
        self.http
            .get(url)
            .basic_auth(&self.email, Some(&self.token))
    }

    async fn send<T: DeserializeOwned>(&self, request: RequestBuilder) -> Result<T, JiraError> {
        let response = request.send().await.map_err(|e| self.network_error(e))?;
        let status = response.status();
        if status.is_success() {
            let body = response.text().await.map_err(|e| self.network_error(e))?;
            return Ok(serde_json::from_str(&body)?);
        }

        Err(match status {
            StatusCode::UNAUTHORIZED => JiraError::LoginRejected,
            StatusCode::NOT_FOUND => JiraError::SiteNotFound(self.host()),
            StatusCode::TOO_MANY_REQUESTS => JiraError::RateLimited {
                retry_after: retry_after(response.headers()),
            },
            _ => JiraError::RequestFailed {
                status: status.as_u16(),
                message: error_message(response).await,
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

/// Jira explains most errors in `errorMessages`. Outages often return HTML instead.
async fn error_message(response: Response) -> String {
    let status = response.status();
    let body = response.text().await.unwrap_or_default();
    let reason = serde_json::from_str::<ErrorBody>(&body)
        .map(|body| body.error_messages.join(" "))
        .unwrap_or_default();

    if !reason.is_empty() {
        reason
    } else if status.is_server_error() {
        "Try again in a moment.".to_owned()
    } else {
        "Check the site address and your Jira permissions.".to_owned()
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

#[derive(Deserialize)]
struct CurrentUser {
    #[serde(rename = "accountId")]
    _account_id: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ErrorBody {
    error_messages: Vec<String>,
}

#[derive(Deserialize)]
struct RawIssue {
    id: String,
    key: String,
    fields: RawFields,
}

#[derive(Deserialize)]
struct RawFields {
    summary: String,
    status: RawStatus,
    priority: Option<Named>,
    assignee: Option<RawUser>,
    updated: Timestamp,
    description: Option<Value>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct RawStatus {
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
    display_name: String,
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
    name: String,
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
                status_category: StatusCategory::from_jira_key(&fields.status.status_category.key),
                status: fields.status.name,
                priority: fields.priority.map(|priority| priority.name),
                assignee: fields.assignee.map(|user| user.display_name),
                updated: fields.updated,
                is_mine: false,
                in_sprint: false,
            },
            description: fields.description,
        }
    }
}
