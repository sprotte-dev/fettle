//! Mirrors the nested JSON that Jira uses for issues.

use jiff::{Timestamp, civil::Date};
use serde::Deserialize;
use serde_json::Value;

use crate::issue::{
    Comment, Fields, Issue, IssueDetails, Kind, Parent, Person, Priority, Project, Status,
    StatusCategory, Transition,
};

#[derive(Deserialize)]
pub(super) struct RawIssue {
    id: String,
    key: String,
    fields: RawFields,
    #[serde(default)]
    transitions: Vec<RawTransition>,
}

#[derive(Deserialize)]
struct RawFields {
    summary: String,
    status: RawStatus,
    priority: Option<Priority>,
    assignee: Option<RawUser>,
    updated: Timestamp,
    issuetype: Option<RawKind>,
    #[serde(default)]
    labels: Vec<String>,
    parent: Option<RawParent>,
    duedate: Option<Date>,
    reporter: Option<RawUser>,
    created: Option<Timestamp>,
    project: Option<Project>,
    description: Option<Value>,
    #[serde(default)]
    comment: RawComments,
}

#[derive(Deserialize)]
struct RawKind {
    id: String,
    name: String,
    #[serde(default)]
    subtask: bool,
}

#[derive(Deserialize)]
struct RawParent {
    id: String,
    key: String,
    fields: RawParentFields,
}

#[derive(Deserialize)]
struct RawParentFields {
    summary: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct RawTransition {
    id: String,
    to: RawStatus,
    #[serde(default)]
    has_screen: bool,
}

/// One page of comments.
#[derive(Default, Deserialize)]
struct RawComments {
    comments: Vec<RawComment>,
    total: u32,
}

#[derive(Deserialize)]
pub(super) struct RawComment {
    id: String,
    author: Option<Named>,
    created: Timestamp,
    body: Value,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct RawStatus {
    id: String,
    name: String,
    status_category: RawStatusCategory,
}

#[derive(Deserialize)]
struct RawStatusCategory {
    key: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct RawUser {
    account_id: String,
    display_name: String,
    #[serde(default)]
    pub(super) active: bool,
    #[serde(default)]
    pub(super) account_type: String,
}

#[derive(Deserialize)]
struct Named {
    #[serde(alias = "displayName")]
    name: String,
}

impl From<RawUser> for Person {
    fn from(raw: RawUser) -> Self {
        Self {
            id: raw.account_id,
            name: raw.display_name,
        }
    }
}

impl From<RawStatus> for Status {
    fn from(raw: RawStatus) -> Self {
        Self {
            id: raw.id,
            name: raw.name,
            category: StatusCategory::from_jira_key(&raw.status_category.key),
        }
    }
}

impl From<RawComment> for Comment {
    fn from(raw: RawComment) -> Self {
        Self {
            id: raw.id,
            author: raw.author.map(|author| author.name),
            created: raw.created,
            body: raw.body,
            is_waiting: false,
        }
    }
}

/// Different ways can lead to the same status. One that needs no input is the best.
fn transitions(raw: Vec<RawTransition>) -> Vec<Transition> {
    let mut transitions: Vec<Transition> = Vec::new();
    for raw in raw {
        let new = Transition {
            id: raw.id,
            to: raw.to.into(),
            needs_input: raw.has_screen,
            resolutions: Vec::new(),
        };
        match transitions
            .iter_mut()
            .find(|known| known.to.id == new.to.id)
        {
            Some(known) if known.needs_input => *known = new,
            Some(_) => {}
            None => transitions.push(new),
        }
    }
    transitions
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
                status: fields.status.into(),
                priority: fields.priority,
                assignee: fields.assignee.map(Person::from),
                updated: fields.updated,
                is_mine: false,
                in_sprint: false,
                fields: Fields {
                    kind: fields.issuetype.map(|kind| Kind {
                        id: kind.id,
                        name: kind.name,
                        is_subtask: kind.subtask,
                    }),
                    labels: fields.labels,
                    parent: fields.parent.map(|parent| Parent {
                        id: parent.id,
                        key: parent.key,
                        summary: parent.fields.summary,
                    }),
                    due: fields.duedate,
                    reporter: fields.reporter.map(Person::from),
                    created: fields.created,
                    project: fields.project,
                },
                is_complete: true,
            },
            details_from: Some(fields.updated),
            description: fields.description,
            transitions: Some(transitions(raw.transitions)),
            comment_count: fields.comment.total,
            comments: fields
                .comment
                .comments
                .into_iter()
                .map(Comment::from)
                .collect(),
        }
    }
}
