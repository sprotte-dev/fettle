//! Finding issues, and everything that needs a search.

use std::{
    collections::{BTreeSet, HashMap},
    time::Duration,
};

use reqwest::Method;
use serde::{Deserialize, de::DeserializeOwned};
use serde_json::json;

use super::{JiraClient, JiraError, LIST_FIELDS, all_fields, raw::RawIssue};
use crate::issue::IssueDetails;

pub(super) const PAGE_SIZE: usize = 100;
const ID_PAGE_SIZE: usize = 5000;
const SPRINT_FIELD_TYPE: &str = "com.pyxis.greenhopper.jira:gh-sprint";
/// Jira's search catches up within seconds, this leaves plenty of room.
const SEARCH_DELAY: Duration = Duration::from_secs(10 * 60);
/// Jira does not accept more in one search.
pub(super) const MAX_RECONCILED: usize = 50;
/// Jira does not accept more in one request for single issues.
pub(crate) const IDS_PER_REQUEST: usize = 100;
/// More results than anyone reads.
const MOST_FOUND: usize = 50;

/// The issues a search has found, or parts of them.
pub(crate) struct Found<T> {
    pub issues: Vec<T>,
    /// Jira has more than the limit.
    pub is_shortened: bool,
}

impl JiraClient {
    /// Loads all issues that match the JQL query.
    pub async fn issues(&self, jql: &str) -> Result<Vec<IssueDetails>, JiraError> {
        let found: Found<RawIssue> = self
            .search(jql, &all_fields(), Some("transitions"), PAGE_SIZE, None)
            .await?;
        Ok(found
            .issues
            .into_iter()
            .map(RawIssue::with_details)
            .collect())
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
        let found: Found<super::RawId> = self.search(jql, "id", None, page_size, limit).await?;
        Ok(Found {
            issues: found.issues.into_iter().map(|issue| issue.id).collect(),
            is_shortened: found.is_shortened,
        })
    }

    /// Loads what a list shows of these issues, at most `IDS_PER_REQUEST` at once. Unlike the
    /// search, this never lags behind and leaves out issues that do not exist any more.
    pub(crate) async fn list_issues(
        &self,
        ids: &[String],
        with_transitions: bool,
    ) -> Result<Vec<IssueDetails>, JiraError> {
        let expand: &[&str] = if with_transitions {
            &["transitions"]
        } else {
            &[]
        };
        let request = self
            .request(Method::POST, "/rest/api/3/issue/bulkfetch")
            .json(&json!({ "issueIdsOrKeys": ids, "fields": LIST_FIELDS, "expand": expand }));
        let answer: BulkAnswer = self.send(request).await?;
        Ok(answer.issues.into_iter().map(IssueDetails::from).collect())
    }

    /// Finds issues by words in any of their texts, the latest first. The last word may be
    /// unfinished.
    pub async fn find(&self, text: &str) -> Result<Vec<IssueDetails>, JiraError> {
        let words: Vec<String> = text
            // Everything else has a meaning of its own in Jira's search.
            .split(|letter: char| !letter.is_alphanumeric())
            .filter(|word| !word.is_empty())
            .map(|word| format!("{word}*"))
            .collect();
        if words.is_empty() {
            return Ok(Vec::new());
        }
        let jql = format!("text ~ \"{}\" ORDER BY updated DESC", words.join(" "));
        let fields = LIST_FIELDS.join(",");
        let found: Found<RawIssue> = self
            .search(&jql, &fields, None, MOST_FOUND, Some(MOST_FOUND))
            .await?;
        Ok(found.issues.into_iter().map(IssueDetails::from).collect())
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
        // The search can lag behind. Without this, an issue the user has just been assigned would
        // vanish from the list for a moment.
        let reconciled: Vec<_> = self
            .changed
            .lock()
            .expect("nothing panics with the lock")
            .iter()
            .rev()
            .filter(|(_, time)| time.elapsed() < SEARCH_DELAY)
            .map(|(id, _)| ("reconcileIssues", id.clone()))
            .collect();
        let mut issues = Vec::new();
        let mut page_token: Option<String> = None;
        loop {
            let request = self
                .get("/rest/api/3/search/jql")
                .query(&[("jql", jql), ("fields", fields)])
                .query(&[("maxResults", page_size)])
                .query(&[("expand", expand), ("nextPageToken", page_token.as_deref())])
                .query(&reconciled);
            let mut page: SearchPage<T> = self.send(request).await?;
            issues.append(&mut page.issues);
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

/// One page of `/rest/api/3/search/jql`.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct SearchPage<T> {
    pub(super) issues: Vec<T>,
    /// Missing on the last page.
    next_page_token: Option<String>,
    is_last: Option<bool>,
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
struct BulkAnswer {
    issues: Vec<RawIssue>,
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
