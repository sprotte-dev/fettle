//! Releases of a project, which Jira calls versions.

use jiff::civil::Date;
use reqwest::Method;
use serde::Deserialize;
use serde_json::{Map, Value, json};

use super::{
    JiraClient, JiraError, board::PAGE_SIZE, fields::number, search::MAX_RECONCILED, unless_refused,
};
use crate::list::{NewRelease, Release, ReleaseChange, ReleaseIssues};

/// Finds the issues of a release that Jira moves to another one, which are not always those without
/// a finished status.
fn unresolved(id: &str) -> String {
    format!("fixVersion = {id} AND resolution = EMPTY")
}

impl JiraClient {
    /// All releases of a project in the order of Jira, with the number of their issues.
    pub(crate) async fn releases(&self, project_id: &str) -> Result<Vec<Release>, JiraError> {
        let raw: Vec<RawRelease> = self
            .pages(
                &format!("/rest/api/3/project/{project_id}/version"),
                &[("orderBy", "sequence"), ("expand", "issuesstatus")],
                PAGE_SIZE,
            )
            .await?;
        Ok(raw.into_iter().map(Release::from).collect())
    }

    /// How many issues of the release have no resolution.
    pub(crate) async fn count_unresolved(&self, id: &str) -> Result<u64, JiraError> {
        let path = format!("/rest/api/3/version/{id}/unresolvedIssueCount");
        let count: RawCount = self.send(self.get(&path)).await?;
        Ok(count.issues_unresolved_count)
    }

    pub(crate) async fn create_release(
        &self,
        project_id: &str,
        new: &NewRelease,
    ) -> Result<Release, JiraError> {
        let request = self
            .request(Method::POST, "/rest/api/3/version")
            .json(&json!({
                "projectId": number(project_id),
                "name": new.name,
                "description": new.description,
                "startDate": new.start,
                "releaseDate": new.date,
            }));
        let raw: RawRelease = self.send(request).await?;
        Ok(raw.into())
    }

    /// The answer leaves out how many issues the release has.
    pub(crate) async fn change_release(
        &self,
        id: &str,
        change: &ReleaseChange,
    ) -> Result<Release, JiraError> {
        let mut body = Map::new();
        let mut set = |name: &str, value: Option<Value>| {
            body.extend(value.map(|value| (name.to_owned(), value)));
        };
        set("name", change.name.as_ref().map(|name| json!(name)));
        let description = change.description.as_ref();
        set("description", description.map(|text| json!(text)));
        set("startDate", change.start.map(|day| json!(day)));
        set("releaseDate", change.date.map(|day| json!(day)));
        set("released", change.is_released.map(Value::from));
        set("archived", change.is_archived.map(Value::from));
        if let Some(other) = &change.move_open_to {
            self.note_issues(&unresolved(id)).await?;
            let address = self.site.join(&format!("/rest/api/3/version/{other}"));
            let address = address.expect("API paths are valid");
            set("moveUnfixedIssuesTo", Some(address.as_str().into()));
        }
        let path = format!("/rest/api/3/version/{id}");
        let request = self.request(Method::PUT, &path).json(&body);
        let raw: RawRelease = self.send(request).await?;
        Ok(raw.into())
    }

    /// The issues get the other release instead, or none. Those that it affected do not: nobody knows
    /// whether the other one has the same problem.
    pub(crate) async fn delete_release(
        &self,
        id: &str,
        move_to: Option<&str>,
    ) -> Result<(), JiraError> {
        self.note_issues(&format!("fixVersion = {id}")).await?;
        let body = match move_to.map(number) {
            Some(other) => json!({ "moveFixIssuesTo": other }),
            None => json!({}),
        };
        let path = format!("/rest/api/3/version/{id}/removeAndSwap");
        self.respond(self.request(Method::POST, &path).json(&body))
            .await?;
        Ok(())
    }

    /// Notes that Jira is about to change these issues, as many as a search can look up again.
    async fn note_issues(&self, jql: &str) -> Result<(), JiraError> {
        let found = self.first_issue_ids(jql, Some(MAX_RECONCILED)).await;
        // Without it, the lists are only up to date a little later.
        for id in unless_refused(found)?
            .iter()
            .flat_map(|found| &found.issues)
        {
            self.note_change(id);
        }
        Ok(())
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct RawRelease {
    id: String,
    project_id: u64,
    name: String,
    description: Option<String>,
    start_date: Option<Date>,
    release_date: Option<Date>,
    #[serde(default)]
    released: bool,
    #[serde(default)]
    archived: bool,
    #[serde(default)]
    issues_status_for_fix_version: RawIssues,
}

#[derive(Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
struct RawIssues {
    unmapped: u64,
    to_do: u64,
    in_progress: u64,
    done: u64,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct RawCount {
    issues_unresolved_count: u64,
}

impl From<RawRelease> for Release {
    fn from(raw: RawRelease) -> Self {
        let issues = raw.issues_status_for_fix_version;
        Self {
            id: raw.id,
            project_id: raw.project_id.to_string(),
            name: raw.name,
            description: raw.description.unwrap_or_default(),
            start: raw.start_date,
            date: raw.release_date,
            is_released: raw.released,
            is_archived: raw.archived,
            issues: ReleaseIssues {
                to_do: issues.to_do + issues.unmapped,
                in_progress: issues.in_progress,
                done: issues.done,
            },
        }
    }
}
