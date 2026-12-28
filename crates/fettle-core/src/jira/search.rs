//! Finding issues, and everything that needs a search.

use std::{
    collections::{BTreeSet, HashMap},
    time::Duration,
};

use serde::{Deserialize, de::DeserializeOwned};

use super::{FIELDS, JiraClient, JiraError, raw::RawIssue};
use crate::issue::IssueDetails;

const PAGE_SIZE: &str = "100";
const ID_PAGE_SIZE: &str = "5000";
const SPRINT_FIELD_TYPE: &str = "com.pyxis.greenhopper.jira:gh-sprint";
/// Jira's search catches up within seconds, this leaves plenty of room.
const SEARCH_DELAY: Duration = Duration::from_secs(10 * 60);
/// Jira does not accept more in one search.
const MAX_RECONCILED: usize = 50;

impl JiraClient {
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
        // The search can lag behind. Without this, an issue the user has just been assigned would
        // vanish from the list for a moment.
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
}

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
