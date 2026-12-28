//! Everything that changes issues.

use reqwest::{Method, Response};
use serde::Deserialize;
use serde_json::{Value, json};

use super::{
    JiraClient, JiraError,
    raw::{RawComment, has_customers},
};
use crate::{
    change::{Edit, LabelChange, plain_text},
    issue::{Comment, Person, Resolution},
};

/// The property that marks comments from Fettle.
const COMMENT_MARK: &str = "dev.sprotte.fettle";
/// The property with which Jira Service Management hides a comment from customers.
const VISIBILITY: &str = "sd.public.comment";

/// A comment from Fettle that has arrived in Jira.
pub(crate) enum Sent {
    Complete(Comment),
    /// The ID of an internal comment that still needs its formatting.
    Unformatted(String),
}

impl JiraClient {
    pub async fn change_status(
        &self,
        issue_id: &str,
        transition_id: &str,
        resolution: Option<&Resolution>,
    ) -> Result<(), JiraError> {
        let mut body = json!({ "transition": { "id": transition_id } });
        if let Some(resolution) = resolution {
            body["fields"] = json!({ "resolution": { "id": resolution.id } });
        }
        self.change(Method::POST, issue_id, "/transitions", &body)
            .await?;
        Ok(())
    }

    pub async fn assign(&self, issue_id: &str, assignee: Option<&Person>) -> Result<(), JiraError> {
        let body = json!({ "accountId": assignee.map(|person| &person.id) });
        self.change(Method::PUT, issue_id, "/assignee", &body)
            .await?;
        Ok(())
    }

    /// Changes one of the fields that Jira edits directly. The status, the assignee and comments
    /// have requests of their own.
    pub(crate) async fn edit(&self, issue_id: &str, edit: &Edit) -> Result<(), JiraError> {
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

    /// Adds a comment that customers of a service project can see. `find_comment` finds it again
    /// by its mark.
    pub(crate) async fn add_comment(
        &self,
        issue_id: &str,
        body: &Value,
        mark: &str,
    ) -> Result<Comment, JiraError> {
        let body = json!({ "body": body, "properties": [marked(mark)] });
        let response = self
            .change(Method::POST, issue_id, "/comment", &body)
            .await?;
        let comment: RawComment = self.read(response).await?;
        Ok(comment.into())
    }

    /// Adds a comment that only the team of a service project can see, and returns its ID. This is
    /// the only documented way to create one that was never public. It takes plain text, so
    /// `format_internal_comment` has to follow. Until then, the mark is part of the text.
    pub(crate) async fn add_internal_comment(
        &self,
        issue_id: &str,
        body: &Value,
        mark: &str,
    ) -> Result<String, JiraError> {
        let text = format!("{}\n\n{}", plain_text(body), mark_in_text(mark));
        self.note_change(issue_id);
        let path = format!("/rest/servicedeskapi/request/{issue_id}/comment");
        let request = self
            .request(Method::POST, &path)
            .json(&json!({ "body": text, "public": false }));
        let comment: RawId = self.send(request).await?;
        Ok(comment.id)
    }

    /// Replaces the plain text of an internal comment, which stays internal.
    pub(crate) async fn format_internal_comment(
        &self,
        issue_id: &str,
        comment_id: &str,
        body: &Value,
        mark: &str,
    ) -> Result<Comment, JiraError> {
        let what = format!("/comment/{comment_id}");
        let body = internal(body, mark);
        let response = self.change(Method::PUT, issue_id, &what, &body).await?;
        let comment: RawComment = self.read(response).await?;
        Ok(comment.into())
    }

    /// For an issue of a service project that is no request, so that customers never see it. Jira
    /// refuses `add_internal_comment` there. The comment is still internal, in case the issue
    /// becomes a request later.
    pub(crate) async fn add_internal_comment_without_request(
        &self,
        issue_id: &str,
        body: &Value,
        mark: &str,
    ) -> Result<Comment, JiraError> {
        let body = internal(body, mark);
        let response = self
            .change(Method::POST, issue_id, "/comment", &body)
            .await?;
        let comment: RawComment = self.read(response).await?;
        Ok(comment.into())
    }

    /// Whether customers can see the issues of a project.
    pub(crate) async fn has_customers(&self, project_id: &str) -> Result<bool, JiraError> {
        let path = format!("/rest/api/3/project/{project_id}");
        let project: RawProjectType = self.send(self.get(&path)).await?;
        Ok(has_customers(&project.kind))
    }

    /// Jira documents the properties for other requests only. If it stopped sending them, this
    /// would fail instead of missing the comment.
    pub(crate) async fn find_comment(
        &self,
        issue_id: &str,
        mark: &str,
    ) -> Result<Option<Sent>, JiraError> {
        let request = self
            .get(&format!("/rest/api/3/issue/{issue_id}/comment"))
            .query(&[
                ("orderBy", "-created"),
                ("maxResults", "100"),
                ("expand", "properties"),
            ]);
        let page: MarkedComments = self.send(request).await?;
        let in_text = mark_in_text(mark);
        Ok(page.comments.into_iter().find_map(|found| {
            let comment = Comment::from(found.comment);
            let has_mark = |property: &RawProperty| {
                property.key == COMMENT_MARK && property.value["id"] == mark
            };
            if found.properties.iter().any(has_mark) {
                Some(Sent::Complete(comment))
            } else if comment.body.to_string().contains(&in_text) {
                Some(Sent::Unformatted(comment.id))
            } else {
                None
            }
        }))
    }

    async fn change(
        &self,
        method: Method,
        issue_id: &str,
        what: &str,
        body: &Value,
    ) -> Result<Response, JiraError> {
        // Even a failed request may have changed the issue.
        self.note_change(issue_id);
        let request = self
            .request(method, &format!("/rest/api/3/issue/{issue_id}{what}"))
            .json(body);
        self.respond(request).await
    }
}

fn internal(body: &Value, mark: &str) -> Value {
    json!({
        "body": body,
        "properties": [marked(mark), { "key": VISIBILITY, "value": { "internal": true } }],
    })
}

fn marked(mark: &str) -> Value {
    json!({ "key": COMMENT_MARK, "value": { "id": mark } })
}

/// The end keeps one mark from being found in a longer one.
fn mark_in_text(mark: &str) -> String {
    format!("(Fettle {mark})")
}

/// How Jira expects a value that is picked from a list.
fn by_id<T>(value: &Option<T>, id: impl Fn(&T) -> &String) -> Value {
    value
        .as_ref()
        .map_or(Value::Null, |value| json!({ "id": id(value) }))
}

#[derive(Deserialize)]
struct RawId {
    id: String,
}

#[derive(Deserialize)]
struct RawProjectType {
    #[serde(rename = "projectTypeKey")]
    kind: String,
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
