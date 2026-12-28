//! Everything that changes issues.

use std::time::Instant;

use reqwest::{Method, Response};
use serde::Deserialize;
use serde_json::{Value, json};

use super::{JiraClient, JiraError, raw::RawComment};
use crate::{
    change::{Edit, LabelChange, document},
    issue::{Comment, Person, Resolution},
};

/// The property that marks comments from Fettle.
const COMMENT_MARK: &str = "dev.sprotte.fettle";

impl JiraClient {
    pub async fn change_status(
        &mut self,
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
}

/// How Jira expects a value that is picked from a list.
fn by_id<T>(value: &Option<T>, id: impl Fn(&T) -> &String) -> Value {
    value
        .as_ref()
        .map_or(Value::Null, |value| json!({ "id": id(value) }))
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
