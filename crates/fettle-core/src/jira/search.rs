//! Finding issues, and everything that needs a search.

use std::{
    collections::{BTreeSet, HashMap, HashSet},
    mem,
    time::Duration,
};

use reqwest::Method;
use serde::{Deserialize, de::DeserializeOwned};
use serde_json::json;

use super::{
    ALL_FIELDS, JiraClient, JiraError, LIST_FIELDS, RawId,
    fields::{CHECKBOXES, FLAG, FieldNames, SPRINT, Schema},
    raw::RawIssue,
};
use crate::{
    fields::{Field, SiteField, kind_in_every_list},
    issue::IssueDetails,
};

pub(super) const PAGE_SIZE: usize = 100;
const ID_PAGE_SIZE: usize = 5000;
/// Jira's search catches up within seconds, this leaves plenty of room.
const SEARCH_DELAY: Duration = Duration::from_secs(10 * 60);
/// Jira does not accept more in one search.
pub(super) const MAX_RECONCILED: usize = 50;
/// Jira does not accept more in one request for single issues.
pub(crate) const IDS_PER_REQUEST: usize = 100;
/// A longer query may not fit into an address.
const LONGEST_IN_ADDRESS: usize = 2000;
/// More results than anyone reads.
const MOST_FOUND: usize = 50;

/// What Jira calls the field that marks an impediment, before it translates the name.
const FLAGGED: &str = "Flagged";

/// What Fettle needs to know about the fields of the site.
pub(crate) struct SiteFields {
    /// All that lists can show.
    pub for_lists: Vec<SiteField>,
    /// The IDs of those that flag an issue. Usually one, but anyone can add a field of this name.
    pub flags: Vec<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct RawConfiguration {
    watching_enabled: bool,
    issue_linking_enabled: Option<bool>,
}

/// The issues a search has found, or parts of them.
pub(crate) struct Found<T> {
    pub issues: Vec<T>,
    /// Jira has more than the limit.
    pub is_shortened: bool,
}

/// The answer to a request for single issues. Those that are neither here nor there do not exist, or
/// the user is not allowed to see them.
#[derive(Default)]
pub(crate) struct Loaded {
    pub issues: Vec<IssueDetails>,
    /// The IDs of those that Jira has, but could not send this time.
    pub failed: Vec<String>,
}

impl Loaded {
    /// Those of the requested issues that Jira does not show the user any more.
    pub(crate) fn gone<'a>(&self, ids: &'a [String]) -> Vec<&'a String> {
        let found = self.issues.iter().map(|details| &details.issue.id);
        let known: HashSet<_> = found.chain(&self.failed).collect();
        ids.iter().filter(|id| !known.contains(id)).collect()
    }
}

impl JiraClient {
    /// Loads all issues that match the JQL query.
    pub async fn issues(&self, jql: &str) -> Result<Vec<IssueDetails>, JiraError> {
        let mut found = self
            .search_described(
                jql,
                ALL_FIELDS,
                Some("transitions,names,schema"),
                PAGE_SIZE,
                None,
                RawIssue::with_details,
            )
            .await?;
        self.add_parents(&mut found.issues).await?;
        Ok(found.issues)
    }

    /// Loads only the IDs of all matching issues. Jira sends thousands of them at once.
    pub async fn issue_ids(&self, jql: &str) -> Result<Vec<String>, JiraError> {
        Ok(self.first_issue_ids(jql, None).await?.issues)
    }

    /// Like `issue_ids`, but stops after `limit` issues.
    pub(crate) async fn first_issue_ids(
        &self,
        jql: &str,
        limit: Option<usize>,
    ) -> Result<Found<String>, JiraError> {
        let page_size = limit.unwrap_or(ID_PAGE_SIZE).min(ID_PAGE_SIZE);
        let found: Found<RawId> = self.search(jql, "id", None, page_size, limit).await?;
        Ok(Found {
            issues: found.issues.into_iter().map(|issue| issue.id).collect(),
            is_shortened: found.is_shortened,
        })
    }

    /// Fails when Jira does not understand the JQL query, or the user may not use a part of it.
    pub(crate) async fn check_query(&self, jql: &str) -> Result<(), JiraError> {
        let found = self.first_issue_ids(jql, Some(1)).await;
        found.map(|_| ()).map_err(in_query)
    }

    /// Loads what a list shows of these issues, at most `IDS_PER_REQUEST` at once. Unlike the
    /// search, this never lags behind.
    /// `chosen` are the IDs of fields that the user wants to see as well.
    pub(crate) async fn list_issues(
        &self,
        ids: &[String],
        chosen: &[String],
        with_transitions: bool,
    ) -> Result<Loaded, JiraError> {
        let chosen_ids = chosen.iter().map(String::as_str);
        let fields: Vec<&str> = LIST_FIELDS.into_iter().chain(chosen_ids).collect();
        let mut expand = Vec::new();
        if with_transitions {
            expand.push("transitions");
        }
        if !chosen.is_empty() {
            expand.extend(["names", "schema"]);
        }
        let request = self
            .request(Method::POST, "/rest/api/3/issue/bulkfetch")
            .json(&json!({ "issueIdsOrKeys": ids, "fields": fields, "expand": expand }));
        let answer: BulkAnswer = self.send(request).await?;
        let issues = answer.issues.into_iter();
        Ok(Loaded {
            issues: issues
                .map(|issue| issue.for_list(&answer.names, chosen))
                .collect(),
            failed: answer.issue_errors.into_iter().map(|raw| raw.id).collect(),
        })
    }

    /// Finds issues by words in any of their texts, the latest first. The last word may be
    /// unfinished. With a project, only its issues take up the limited number of results.
    pub async fn find(
        &self,
        text: &str,
        project_id: Option<&str>,
    ) -> Result<Vec<IssueDetails>, JiraError> {
        let words: Vec<String> = text
            // Everything else has a meaning of its own in Jira's search.
            .split(|letter: char| !letter.is_alphanumeric())
            .filter(|word| !word.is_empty())
            .map(|word| format!("{word}*"))
            .collect();
        if words.is_empty() {
            return Ok(Vec::new());
        }
        let project = project_id.map_or_else(String::new, |id| format!(" AND project = {id}"));
        let words = words.join(" ");
        let jql = format!("text ~ \"{words}\"{project} ORDER BY updated DESC");
        let fields = LIST_FIELDS.join(",");
        let found: Found<RawIssue> = self
            .search(&jql, &fields, None, MOST_FOUND, Some(MOST_FOUND))
            .await?;
        Ok(found.issues.into_iter().map(IssueDetails::from).collect())
    }

    /// The field that holds the sprints of an issue. Its ID differs between sites, and sites
    /// without Jira Software do not have it.
    pub async fn sprint_field(&self) -> Result<Option<String>, JiraError> {
        Ok(self
            .all_fields()
            .await?
            .into_iter()
            .find(|field| field.schema.custom.as_deref() == Some(SPRINT))
            .map(|field| field.id))
    }

    pub(crate) async fn site_fields(&self) -> Result<SiteFields, JiraError> {
        let fields = self.all_fields().await?;
        let flags = fields.iter().filter(|field| field.is_flag());
        Ok(SiteFields {
            flags: flags.map(|field| field.id.clone()).collect(),
            for_lists: fields.into_iter().filter_map(RawField::for_lists).collect(),
        })
    }

    /// Whether the administrators let people watch issues.
    pub(crate) async fn has_watching(&self) -> Result<bool, JiraError> {
        Ok(self.configuration().await?.watching_enabled)
    }

    /// Whether the administrators have turned off links.
    pub(super) async fn has_no_links(&self) -> Result<bool, JiraError> {
        Ok(self.configuration().await?.issue_linking_enabled == Some(false))
    }

    async fn configuration(&self) -> Result<RawConfiguration, JiraError> {
        self.send(self.get("/rest/api/3/configuration")).await
    }

    async fn all_fields(&self) -> Result<Vec<RawField>, JiraError> {
        self.send(self.get("/rest/api/3/field")).await
    }

    /// The running sprints that contain at least one issue matching the JQL query.
    pub async fn active_sprints(
        &self,
        jql: &str,
        sprint_field: &str,
    ) -> Result<BTreeSet<u64>, JiraError> {
        let jql = format!("({jql}) AND sprint in openSprints()");
        let found: Found<RawSprints> = self
            .search(&jql, sprint_field, None, PAGE_SIZE, None)
            .await?;
        Ok(found
            .issues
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
        expand: Option<&str>,
        page_size: usize,
        limit: Option<usize>,
    ) -> Result<Found<T>, JiraError> {
        self.search_described(jql, fields, expand, page_size, limit, |issue, _| issue)
            .await
    }

    /// Also tells `read` how Jira describes the fields, if `expand` asks for it. Issues with all
    /// their fields are large, so none of them stays in memory longer than its page.
    async fn search_described<T: DeserializeOwned, U>(
        &self,
        jql: &str,
        fields: &str,
        expand: Option<&str>,
        page_size: usize,
        limit: Option<usize>,
        read: impl Fn(T, &FieldNames) -> U,
    ) -> Result<Found<U>, JiraError> {
        // The search can lag behind. Without this, an issue the user has just been assigned would
        // vanish from the list for a moment.
        let reconciled: Vec<_> = self
            .changed
            .lock()
            .expect("nothing panics with the lock")
            .iter()
            .rev()
            .filter(|(_, time)| time.elapsed() < SEARCH_DELAY)
            .map(|(id, _)| id.clone())
            .collect();
        let mut issues = Vec::new();
        let mut page_token: Option<String> = None;
        loop {
            let request = if jql.len() > LONGEST_IN_ADDRESS {
                let ids: Vec<u64> = reconciled.iter().flat_map(|id| id.parse()).collect();
                let mut body = json!({
                    "jql": jql,
                    "fields": fields.split(',').collect::<Vec<_>>(),
                    "maxResults": page_size,
                    "reconcileIssues": ids,
                });
                if let Some(expand) = expand {
                    body["expand"] = expand.into();
                }
                if let Some(token) = &page_token {
                    body["nextPageToken"] = token.as_str().into();
                }
                self.request(Method::POST, "/rest/api/3/search/jql")
                    .json(&body)
            } else {
                let reconciled: Vec<_> = reconciled
                    .iter()
                    .map(|id| ("reconcileIssues", id))
                    .collect();
                self.get("/rest/api/3/search/jql")
                    .query(&[("jql", jql), ("fields", fields)])
                    .query(&[("maxResults", page_size)])
                    .query(&[("expand", expand), ("nextPageToken", page_token.as_deref())])
                    .query(&reconciled)
            };
            let mut page: SearchPage<T> = self.send(request).await?;
            let new = mem::take(&mut page.issues).into_iter();
            issues.extend(new.map(|issue| read(issue, &page.names)));
            if let Some(limit) = limit
                && (issues.len() > limit || issues.len() == limit && page.next_page_token.is_some())
            {
                issues.truncate(limit);
                return Ok(Found {
                    issues,
                    is_shortened: true,
                });
            }

            // A partial list must not pass as complete, because saving it removes the rest.
            page_token = page.next_token(page_token)?;
            if page_token.is_none() {
                return Ok(Found {
                    issues,
                    is_shortened: false,
                });
            }
        }
    }
}

/// A query that the user has written can be wrong, and only Jira knows why.
pub(crate) fn in_query(error: JiraError) -> JiraError {
    match error {
        JiraError::RequestFailed {
            status: 400,
            message,
        } => JiraError::InvalidQuery(message),
        error => error,
    }
}

/// One page of `/rest/api/3/search/jql`.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct SearchPage<T> {
    pub(super) issues: Vec<T>,
    /// Missing on the last page.
    next_page_token: Option<String>,
    is_last: Option<bool>,
    #[serde(flatten)]
    names: FieldNames,
}

impl<T> SearchPage<T> {
    pub(super) fn next_token(self, previous: Option<String>) -> Result<Option<String>, JiraError> {
        match self.next_page_token {
            None if self.is_last == Some(false) => Err(JiraError::IncompleteResults),
            Some(token) if Some(&token) == previous.as_ref() => Err(JiraError::IncompleteResults),
            next => Ok(next),
        }
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct BulkAnswer {
    issues: Vec<RawIssue>,
    /// Only errors that can go away. Jira just leaves out what the user cannot see.
    #[serde(default)]
    issue_errors: Vec<RawId>,
    #[serde(flatten)]
    names: FieldNames,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct RawField {
    id: String,
    /// In the user's language.
    #[serde(default)]
    name: String,
    untranslated_name: Option<String>,
    #[serde(default)]
    schema: Schema,
    /// Where the field exists. Missing for those that Jira has built in.
    scope: Option<RawScope>,
}

#[derive(Deserialize)]
struct RawScope {
    /// Set when only one team uses the field.
    project: Option<RawId>,
}

impl RawField {
    /// Some sites have a type of its own for it, all others only the name.
    fn is_flag(&self) -> bool {
        let name = self.untranslated_name.as_ref().unwrap_or(&self.name);
        match self.schema.custom.as_deref() {
            Some(FLAG) => true,
            Some(CHECKBOXES) => name == FLAGGED,
            _ => false,
        }
    }

    fn for_lists(self) -> Option<SiteField> {
        let kind = kind_in_every_list(&self.id)
            .or_else(|| self.schema.kind().filter(|kind| kind.fits_lists()))?;
        Some(SiteField {
            field: Field {
                id: self.id,
                name: self.name,
                kind,
            },
            project_id: self.scope.and_then(|scope| scope.project).map(|raw| raw.id),
        })
    }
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
