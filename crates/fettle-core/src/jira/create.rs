//! Creating issues, and what Jira asks for.

use jiff::Timestamp;
use reqwest::{Method, RequestBuilder, StatusCode};
use serde::Deserialize;
use serde_json::{Value, json};

use super::{
    ErrorBody, JiraClient, JiraError, execute,
    fields::{FieldMeta, sort_form, write},
    hint,
    raw::{RawKind, RawProject},
    search,
};
use crate::{
    create::{Attempt, CreateField, CreateForm, CreateType, NewIssue},
    fields::{DUE, Field, FieldType, FilledField, FormField},
    issue::Priority,
};

/// Jira does not accept more.
const PAGE_SIZE: usize = 200;
/// The property that marks issues from Fettle.
const ISSUE_MARK: &str = "dev.sprotte.fettle";
/// The clocks of Jira's servers can differ a little.
const OVERLAP_MINUTES: i64 = 5;
/// Leaves an option field empty. Jira replaces `null` with the default value.
const NO_OPTION: &str = "-1";

pub(crate) enum Sent {
    Created { id: String, key: String },
    Refused(ErrorBody),
    Unknown(JiraError),
}

impl JiraClient {
    /// The types of issues the user can create in this project.
    pub(crate) async fn create_types(
        &self,
        project_id: &str,
    ) -> Result<Vec<CreateType>, JiraError> {
        let path = format!("/rest/api/3/issue/createmeta/{project_id}/issuetypes");
        let mut types = Vec::new();
        loop {
            let page: TypePage = self.send(self.meta_page(&path, types.len())).await?;
            let is_empty = page.issue_types.is_empty();
            types.extend(page.issue_types.into_iter().map(|raw| CreateType {
                level: raw.hierarchy_level,
                kind: raw.kind.into(),
            }));
            if is_empty || types.len() >= page.total {
                return Ok(types);
            }
        }
    }

    pub(crate) async fn create_form(
        &self,
        project_id: &str,
        type_id: &str,
    ) -> Result<CreateForm, JiraError> {
        let path = format!("/rest/api/3/issue/createmeta/{project_id}/issuetypes/{type_id}");
        let mut fields = Vec::new();
        loop {
            let page: FieldPage = self.send(self.meta_page(&path, fields.len())).await?;
            let is_empty = page.fields.is_empty();
            fields.extend(page.fields);
            if is_empty || fields.len() >= page.total {
                return Ok(form(fields));
            }
        }
    }

    fn meta_page(&self, path: &str, start: usize) -> RequestBuilder {
        self.get(path)
            .query(&[("startAt", start), ("maxResults", PAGE_SIZE)])
    }

    /// An error means that Jira does not have the issue. `Sent::Unknown` means that it may.
    pub(crate) async fn create(
        &self,
        new: &NewIssue,
        attempt: &Attempt,
        user_id: &str,
    ) -> Result<Sent, JiraError> {
        let request = self
            .request(Method::POST, "/rest/api/3/issue")
            // Still an experiment of Jira. Without it, more reasons are about the whole issue.
            .query(&[("preferFieldAssociatedErrors", true)])
            .json(&json!({
                "fields": fields(new, user_id),
                "properties": [{ "key": ISSUE_MARK, "value": { "id": attempt.mark } }],
            }));
        let response = match execute(request, true).await {
            Ok(response) => response,
            Err(error) if error.is_connect() => return Err(self.network_error(error)),
            Err(error) => return Ok(Sent::Unknown(self.network_error(error))),
        };

        let status = response.status();
        if status.is_success() {
            return Ok(match self.read::<RawCreated>(response).await {
                Ok(RawCreated { id, key }) => {
                    self.note_change(&id);
                    Sent::Created { id, key }
                }
                Err(error) => Sent::Unknown(error),
            });
        }
        let error = |result: Result<_, _>| result.expect_err("the status is not a success");
        match status {
            StatusCode::UNAUTHORIZED | StatusCode::TOO_MANY_REQUESTS => {
                return Err(error(self.check(response).await));
            }
            // Something between here and Jira can answer these although Jira has the request.
            _ if status.is_server_error() || status == StatusCode::REQUEST_TIMEOUT => {
                return Ok(Sent::Unknown(error(self.check(response).await)));
            }
            _ => {}
        }
        let body = response.text().await.unwrap_or_default();
        let mut refusal: ErrorBody = serde_json::from_str(&body).unwrap_or_default();
        if refusal.error_messages.is_empty() && refusal.errors.is_empty() {
            refusal.error_messages.push(hint(status).to_owned());
        }
        Ok(Sent::Refused(refusal))
    }

    /// Looks for an issue after a lost response, by its mark. Returns its ID. The search needs a
    /// moment to know a new issue, so `None` does not mean that there is none.
    pub(crate) async fn find_created(
        &self,
        attempt: &Attempt,
    ) -> Result<Option<String>, JiraError> {
        let minutes = Timestamp::now().duration_since(attempt.started).as_mins();
        let jql = format!(
            "project = {} AND creator = currentUser() AND created >= -{}m ORDER BY created ASC",
            attempt.project_id,
            minutes.max(0) + OVERLAP_MINUTES,
        );
        let mut token: Option<String> = None;
        loop {
            let request = self
                .get("/rest/api/3/search/jql")
                .query(&[
                    ("jql", jql.as_str()),
                    ("fields", "summary"),
                    ("properties", ISSUE_MARK),
                ])
                .query(&[("maxResults", search::PAGE_SIZE)])
                .query(&[("nextPageToken", token.as_deref())]);
            let page: search::SearchPage<MarkedIssue> = self.send(request).await?;
            for issue in &page.issues {
                if issue.properties[ISSUE_MARK]["id"] == attempt.mark {
                    self.note_change(&issue.id);
                    return Ok(Some(issue.id.clone()));
                }
            }
            token = page.next_token(token)?;
            if token.is_none() {
                return Ok(None);
            }
        }
    }
}

fn fields(new: &NewIssue, user_id: &str) -> Value {
    let mut fields = json!({
        "project": { "id": new.project.id },
        "issuetype": { "id": new.kind.id },
        "summary": new.summary,
    });
    if let Some(description) = &new.description {
        fields["description"] = description.clone();
    }
    if let Some(assignee) = &new.assignee {
        fields["assignee"] = json!({ "id": assignee.id });
    }
    if let Some(priority) = &new.priority {
        fields["priority"] = json!({ "id": priority.id });
    }
    if !new.labels.is_empty() {
        fields["labels"] = json!(new.labels);
    }
    if let Some(parent) = &new.parent {
        fields["parent"] = json!({ "id": parent.id });
    }
    if new.needs_reporter {
        fields["reporter"] = json!({ "id": user_id });
    }
    for FilledField { field, value } in &new.fields {
        fields[&field.id] = write(field.kind, Some(value));
    }
    for field in &new.emptied {
        fields[&field.id] = json!({ "id": NO_OPTION });
    }
    fields
}

fn form(raw: Vec<RawField>) -> CreateForm {
    let mut form = CreateForm::default();
    for RawField {
        field_id: id,
        has_default_value,
        default_value,
        meta,
    } in raw
    {
        // The window only shows the default values of the other fields.
        let default = default_value
            .filter(|_| !matches!(id.as_str(), "assignee" | "labels"))
            .and_then(|value| meta.read_default(&id, value));
        // Whoever sees the default value can also remove it, and Jira requires one anyway.
        let is_missing = meta.required && !has_default_value;
        let is_required = is_missing || meta.required && default.is_some();
        let known = match id.as_str() {
            "summary" => CreateField::Summary,
            "description" => CreateField::Description,
            "assignee" => CreateField::Assignee,
            "priority" => CreateField::Priority,
            "labels" => CreateField::Labels,
            "parent" => CreateField::Parent,
            // These are always sent.
            "issuetype" => continue,
            "project" => {
                let project = meta.allowed_values.into_iter().next();
                form.has_customers = project
                    .and_then(|value| serde_json::from_value::<RawProject>(value).ok())
                    .and_then(|project| project.has_customers());
                continue;
            }
            "reporter" => {
                form.needs_reporter = is_required;
                continue;
            }
            _ => {
                let name = meta.name.clone();
                let other = if id == DUE {
                    // It has its own place in an issue, but not in a new one.
                    Some(FormField {
                        field: Field::due(meta.name),
                        is_required,
                        has_retired_options: false,
                    })
                } else {
                    meta.read(id.clone(), &["set"], &mut form.options)
                };
                match other {
                    Some(other) if other.field.kind != FieldType::Other => {
                        form.defaults.extend(default.map(|value| (id, value)));
                        form.others.push(FormField {
                            is_required,
                            ..other
                        });
                    }
                    // Only a problem when Jira insists on it.
                    _ => form.unsupported.extend(is_missing.then_some(name)),
                }
                continue;
            }
        };
        if known == CreateField::Priority {
            let values = meta.allowed_values.into_iter();
            form.priorities = values
                .filter_map(|value| serde_json::from_value(value).ok())
                .collect::<Vec<Priority>>();
        }
        form.defaults.extend(default.map(|value| (id, value)));
        form.fields.push(known);
        if is_required {
            form.required.push(known);
        }
    }
    sort_form(&mut form.others);
    form
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct TypePage {
    issue_types: Vec<RawCreateType>,
    #[serde(default)]
    total: usize,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct RawCreateType {
    #[serde(flatten)]
    kind: RawKind,
    hierarchy_level: Option<i32>,
}

#[derive(Deserialize)]
struct FieldPage {
    fields: Vec<RawField>,
    #[serde(default)]
    total: usize,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct RawField {
    field_id: String,
    #[serde(default)]
    has_default_value: bool,
    /// Missing for some fields that have one, such as people.
    default_value: Option<Value>,
    #[serde(flatten)]
    meta: FieldMeta,
}

#[derive(Deserialize)]
struct RawCreated {
    id: String,
    key: String,
}

#[derive(Deserialize)]
struct MarkedIssue {
    id: String,
    /// Issues from elsewhere may have none.
    #[serde(default)]
    properties: Value,
}
