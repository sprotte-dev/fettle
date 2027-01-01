//! Everything that changes issues.

use std::collections::{HashMap, HashSet};

use jiff::{SignedDuration, Timestamp};
use reqwest::{Method, Response, StatusCode};
use serde::Deserialize;
use serde_json::{Value, json};

use super::{
    JiraClient, JiraError, fields,
    raw::{RawComment, RawComments, has_customers},
};
use crate::{
    change::{
        Audience, Edit, EntriesEdit, FieldEdit, LabelChange, NewComment, NewStatus,
        legacy_plain_text, plain_text,
    },
    fields::{Choice, FilledField},
    issue::{Comment, CommentRights, Content, Deletable, Person, Resolution},
};

/// The property that marks comments from Fettle.
const COMMENT_MARK: &str = "dev.sprotte.fettle";
/// The property with which Jira Service Management hides a comment from customers.
const VISIBILITY: &str = "sd.public.comment";
/// How far the clocks of the computer and of Jira may be apart.
const CLOCK_TOLERANCE: SignedDuration = SignedDuration::from_mins(5);

/// A comment from Fettle that has arrived in Jira.
pub(crate) enum Sent {
    Complete(Comment),
    /// The ID of an internal comment that still needs its formatting.
    Unformatted(String),
    Ambiguous,
}

#[derive(Deserialize)]
struct RawPermissions {
    permissions: HashMap<String, RawPermission>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct RawPermission {
    have_permission: bool,
}

/// Leaves everything else in the field as it is.
fn additions<T>(added: &[T], removed: &[T], write: impl Fn(&T) -> Value) -> Vec<Value> {
    let add = added.iter().map(|entry| json!({ "add": write(entry) }));
    let remove = removed
        .iter()
        .map(|entry| json!({ "remove": write(entry) }));
    add.chain(remove).collect()
}

impl JiraClient {
    pub async fn change_status(
        &self,
        issue_id: &str,
        transition_id: &str,
        new: &NewStatus,
    ) -> Result<(), JiraError> {
        let mut body = json!({ "transition": { "id": transition_id } });
        if let Some(resolution) = &new.resolution {
            body["fields"]["resolution"] = json!({ "id": resolution.id });
        }
        for FilledField { field, value } in &new.fields {
            body["fields"][&field.id] = fields::write(field.kind, Some(value));
        }
        self.change_without_answer(Method::POST, issue_id, "/transitions", &body)
            .await
    }

    /// For an issue that has the status already. `editmeta` never names the resolution, so only the
    /// answer says whether this is possible.
    pub(crate) async fn change_resolution(
        &self,
        issue_id: &str,
        resolution: &Resolution,
    ) -> Result<(), JiraError> {
        let body = json!({ "fields": { "resolution": { "id": resolution.id } } });
        self.change_without_answer(Method::PUT, issue_id, "", &body)
            .await
    }

    pub async fn assign(&self, issue_id: &str, assignee: Option<&Person>) -> Result<(), JiraError> {
        let body = json!({ "accountId": assignee.map(|person| &person.id) });
        self.change_without_answer(Method::PUT, issue_id, "/assignee", &body)
            .await
    }

    /// Lets the user watch the issue or stop doing so. Repeating it changes nothing.
    pub(crate) async fn watch(
        &self,
        issue_id: &str,
        user_id: &str,
        is_watching: bool,
    ) -> Result<(), JiraError> {
        if is_watching {
            return self
                .change_without_answer(Method::POST, issue_id, "/watchers", &json!(user_id))
                .await;
        }
        self.note_change(issue_id);
        let path = format!("/rest/api/3/issue/{issue_id}/watchers");
        let request = self
            .request(Method::DELETE, &path)
            .query(&[("accountId", user_id)]);
        confirmed(&self.respond(request).await?)
    }

    /// Changes one of the fields. The status, comments and watching have requests of their own.
    pub(crate) async fn edit(&self, issue_id: &str, edit: &Edit) -> Result<(), JiraError> {
        let body = match edit {
            Edit::Assignee(assignee) => return self.assign(issue_id, assignee.as_ref()).await,
            Edit::Summary(summary) => json!({ "fields": { "summary": summary } }),
            Edit::Description(text) => json!({ "fields": { "description": text } }),
            Edit::Priority(priority) => {
                json!({ "fields": { "priority": by_id(priority, |p| &p.id) } })
            }
            Edit::Due(due) => json!({ "fields": { "duedate": due } }),
            Edit::Parent(parent) => json!({ "fields": { "parent": by_id(parent, |p| &p.id) } }),
            Edit::Labels(LabelChange { added, removed }) => {
                let label = |label: &String| json!(label);
                json!({ "update": { "labels": additions(added, removed, label) } })
            }
            Edit::Field(FieldEdit { field, value }) => {
                let value = fields::write(field.kind, value.as_ref());
                json!({ "fields": { (field.id.as_str()): value } })
            }
            Edit::Entries(EntriesEdit {
                field,
                added,
                removed,
            }) => {
                let entry = |entry: &Choice| fields::write_entry(field.kind, entry);
                let changes = additions(added, removed, entry);
                json!({ "update": { (field.id.as_str()): changes } })
            }
            Edit::Status(_) | Edit::Comment(_) | Edit::CommentText(_) | Edit::Watching(_) => {
                unreachable!("these have requests of their own")
            }
        };
        self.change_without_answer(Method::PUT, issue_id, "", &body)
            .await
    }

    /// Adds a comment that customers of a service project can see. `find_comment` finds it again
    /// by its mark.
    pub(crate) async fn add_comment(
        &self,
        issue_id: &str,
        comment: &NewComment,
        mark: &str,
    ) -> Result<Comment, JiraError> {
        let body = json!({ "body": comment.body, "properties": [marked(mark)] });
        self.post_comment(issue_id, comment, body).await
    }

    async fn post_comment(
        &self,
        issue_id: &str,
        comment: &NewComment,
        mut body: Value,
    ) -> Result<Comment, JiraError> {
        if let Some(parent) = &comment.parent_id {
            body["parentId"] = parent.as_str().into();
        }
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
        let text = internal_text(&plain_text(body), mark);
        self.note_change(issue_id);
        let path = format!("/rest/servicedeskapi/request/{issue_id}/comment");
        let request = self
            .request(Method::POST, &path)
            .json(&json!({ "body": text, "public": false }));
        let comment: super::RawId = self.send(request).await?;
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

    /// For what `add_internal_comment` cannot do: replies, and comments on an issue of a service
    /// project that is no request. Customers never see such an issue, but it can become a request
    /// later. The comment is internal from the start, but Jira does not document that.
    pub(crate) async fn add_internal_comment_at_once(
        &self,
        issue_id: &str,
        comment: &NewComment,
        mark: &str,
    ) -> Result<Comment, JiraError> {
        let body = internal(&comment.body, mark);
        self.post_comment(issue_id, comment, body).await
    }

    pub(crate) async fn delete_comment(
        &self,
        issue_id: &str,
        comment_id: &str,
    ) -> Result<(), JiraError> {
        self.delete(issue_id, &comment_path(issue_id, comment_id))
            .await
    }

    /// Deletes something that belongs to the issue.
    pub(super) async fn delete(&self, issue_id: &str, path: &str) -> Result<(), JiraError> {
        self.note_change(issue_id);
        let response = self.respond(self.request(Method::DELETE, path)).await?;
        confirmed(&response)
    }

    /// `None` when the comment is gone, or the whole issue.
    pub(crate) async fn comment(
        &self,
        issue_id: &str,
        comment_id: &str,
    ) -> Result<Option<Comment>, JiraError> {
        let request = self.get(&comment_path(issue_id, comment_id));
        match self.send::<RawComment>(request).await {
            Ok(comment) => Ok(Some(comment.into())),
            Err(JiraError::RequestFailed { status: 404, .. }) => Ok(None),
            Err(error) => Err(error),
        }
    }

    /// Changes only the text. Jira keeps the thread, who can see the comment and the mark. A text
    /// for the team also makes the comment internal, in case someone has just published it.
    pub(crate) async fn change_comment(
        &self,
        issue_id: &str,
        comment_id: &str,
        body: &Value,
        is_internal: bool,
    ) -> Result<(), JiraError> {
        let what = format!("/comment/{comment_id}");
        let mut body = json!({ "body": body });
        if is_internal {
            body["properties"] = json!([only_team()]);
        }
        let response = self.change(Method::PUT, issue_id, &what, &body).await?;
        let _: RawComment = self.read(response).await?;
        Ok(())
    }

    /// Adds what the user can do with the comments and attachments of an issue.
    pub(crate) async fn add_rights(
        &self,
        issue_id: &str,
        content: &mut Content,
    ) -> Result<(), JiraError> {
        let names = [
            "EDIT_OWN_COMMENTS",
            "EDIT_ALL_COMMENTS",
            "DELETE_OWN_COMMENTS",
            "DELETE_ALL_COMMENTS",
            "DELETE_OWN_ATTACHMENTS",
            "DELETE_ALL_ATTACHMENTS",
        ];
        let request = self
            .get("/rest/api/3/mypermissions")
            .query(&[("issueId", issue_id), ("permissions", &names.join(","))]);
        let RawPermissions { permissions } = self.send(request).await?;
        let [
            edit_own,
            edit_all,
            delete_own,
            delete_all,
            own_files,
            all_files,
        ] = names.map(|name| {
            let permission = permissions.get(name);
            permission.is_some_and(|permission| permission.have_permission)
        });
        content.rights = Some(CommentRights {
            can_edit: edit_own || edit_all,
            can_delete: delete_own || delete_all,
        });
        content.deletable = Some(match (all_files, own_files) {
            (true, _) => Deletable::All,
            (false, true) => Deletable::Own,
            (false, false) => Deletable::None,
        });
        Ok(())
    }

    /// Whether customers can see the issues of a project.
    pub(crate) async fn has_customers(&self, project_id: &str) -> Result<bool, JiraError> {
        let path = format!("/rest/api/3/project/{project_id}");
        let project: RawProjectType = self.send(self.get(&path)).await?;
        Ok(has_customers(&project.kind))
    }

    /// Jira documents the properties for other requests only. If it stopped sending them, this
    /// would fail instead of missing the comment. The same goes for a comment that Fettle cannot
    /// read, unless it finds the right one elsewhere.
    ///
    /// A comment from before `written` can have the same text by chance.
    pub(crate) async fn find_comment(
        &self,
        issue_id: &str,
        mark: &str,
        user_id: &str,
        sent: &NewComment,
        written: Timestamp,
    ) -> Result<Option<Sent>, JiraError> {
        let texts = [plain_text(&sent.body), legacy_plain_text(&sent.body)];
        let expected = (sent.audience != Some(Audience::Customers))
            .then(|| texts.each_ref().map(|text| internal_text(text, mark)));
        let marker = format!("(Fettle {mark})");
        let mut may_be_there = false;
        let mut saw_unreadable = false;
        let mut candidate = None;
        let mut seen = HashSet::new();
        let mut start = 0;
        let mut total = 0;
        loop {
            let request = self
                .get(&format!("/rest/api/3/issue/{issue_id}/comment"))
                .query(&[
                    ("orderBy", "-created"),
                    ("maxResults", "100"),
                    ("expand", "properties"),
                ])
                .query(&[("startAt", start)]);
            let page: RawComments<MarkedComment> = self.send(request).await?;
            if page.comments.is_empty() && start < page.total as usize {
                return Err(JiraError::IncompleteResults);
            }
            let next = page.next_start(start);
            total = total.max(page.total as usize);
            for found in page.comments {
                let comment = Comment::from(found.comment);
                if comment.id.is_empty() {
                    return Err(JiraError::IncompleteResults);
                }
                seen.insert(comment.id.clone());
                let mut marks = found.properties.iter().filter(|p| p.key == COMMENT_MARK);
                if let Some(property) = marks.next() {
                    if marks.next().is_some() || !property.value["id"].is_string() {
                        saw_unreadable = true;
                    } else if property.value["id"] == mark {
                        return Ok(Some(Sent::Complete(comment)));
                    }
                    continue;
                }
                // A later comment can quote the mark. Prefer a property on any page and
                // only format a unique copy of the plain text we sent to the service desk.
                let Some(expected) = &expected else { continue };
                let is_own = comment.is_internal
                    && !user_id.is_empty()
                    && comment
                        .author
                        .as_ref()
                        .is_some_and(|user| user.id == user_id);
                let shown = plain_text(&comment.body);
                may_be_there |= shown.contains(&marker)
                    || comment.body.to_string().contains(&marker)
                    // Someone may have removed the mark from the text in Jira.
                    || is_own
                        && comment.created >= written - CLOCK_TOLERANCE
                        && texts.iter().any(|text| text.trim() == shown.trim());
                // A reply never starts as plain text, so there is nothing to format.
                if is_own
                    && sent.parent_id.is_none()
                    && unformatted_text(&comment.body).is_some_and(|text| expected.contains(&text))
                {
                    match &candidate {
                        None => candidate = Some(Sent::Unformatted(comment.id)),
                        Some(Sent::Unformatted(id)) if *id == comment.id => {}
                        _ => candidate = Some(Sent::Ambiguous),
                    }
                }
            }
            let Some(next) = next else {
                // Overlapping pages can repeat IDs, even when Jira ignores startAt entirely.
                if saw_unreadable || seen.len() < total {
                    return Err(JiraError::IncompleteResults);
                }
                return Ok(candidate.or(may_be_there.then_some(Sent::Ambiguous)));
            };
            start = next;
        }
    }

    /// For changes that Jira confirms without an answer. Any other success is not from Jira, or
    /// not about this change.
    async fn change_without_answer(
        &self,
        method: Method,
        issue_id: &str,
        what: &str,
        body: &Value,
    ) -> Result<(), JiraError> {
        let response = self.change(method, issue_id, what, body).await?;
        confirmed(&response)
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

fn confirmed(response: &Response) -> Result<(), JiraError> {
    if response.status() == StatusCode::NO_CONTENT {
        Ok(())
    } else {
        Err(JiraError::Unconfirmed)
    }
}

fn comment_path(issue_id: &str, comment_id: &str) -> String {
    format!("/rest/api/3/issue/{issue_id}/comment/{comment_id}")
}

fn internal(body: &Value, mark: &str) -> Value {
    json!({
        "body": body,
        "properties": [marked(mark), only_team()],
    })
}

fn only_team() -> Value {
    json!({ "key": VISIBILITY, "value": { "internal": true } })
}

fn marked(mark: &str) -> Value {
    json!({ "key": COMMENT_MARK, "value": { "id": mark } })
}

fn internal_text(text: &str, mark: &str) -> String {
    format!("{text}\n\n(Fettle {mark})")
}

/// Flattening arbitrary rich text can hide additional content that a PUT would erase.
fn unformatted_text(body: &Value) -> Option<String> {
    if body["type"] != "doc" {
        return None;
    }
    let blocks = body["content"].as_array()?;
    if let [Value::String(text)] = blocks.as_slice() {
        return Some(text.clone());
    }
    for block in blocks {
        if block["type"] != "paragraph" {
            return None;
        }
        for node in block["content"].as_array()? {
            if node.get("content").is_some() || node.get("marks").is_some() {
                return None;
            }
            match node["type"].as_str() {
                Some("text") if node["text"].is_string() => {}
                Some("hardBreak") => {}
                _ => return None,
            }
        }
    }
    Some(plain_text(body))
}

/// How Jira expects a value that is picked from a list.
fn by_id<T>(value: &Option<T>, id: impl Fn(&T) -> &String) -> Value {
    value
        .as_ref()
        .map_or(Value::Null, |value| json!({ "id": id(value) }))
}

#[derive(Deserialize)]
struct RawProjectType {
    #[serde(rename = "projectTypeKey")]
    kind: String,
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
