//! Mirrors the nested JSON that Jira uses for issues.

use std::collections::HashMap;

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
    /// Missing when they were not asked for.
    transitions: Option<Vec<RawTransition>>,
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
    project: Option<RawProject>,
    description: Option<Value>,
    comment: Option<RawComments>,
}

#[derive(Deserialize)]
struct RawKind {
    id: String,
    name: String,
    #[serde(default)]
    subtask: bool,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct RawProject {
    id: String,
    key: String,
    name: String,
    project_type_key: Option<String>,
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
    fields: Option<HashMap<String, RawFormField>>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct RawFormField {
    required: bool,
    #[serde(default)]
    has_default_value: bool,
    #[serde(default)]
    allowed_values: Vec<Value>,
}

/// One page of comments.
#[derive(Deserialize)]
struct RawComments {
    comments: Vec<RawComment>,
    total: u32,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct RawComment {
    id: String,
    author: Option<Named>,
    created: Timestamp,
    body: Value,
    /// Also `true` outside of service projects.
    jsd_public: Option<bool>,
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

/// Whether customers can see the issues of a project of this type. A type that Fettle does not know
/// counts as one of these, because an internal comment must never become public.
pub(super) fn has_customers(project_type: &str) -> bool {
    !matches!(project_type, "software" | "business" | "product_discovery")
}

impl RawProject {
    fn has_customers(&self) -> Option<bool> {
        let kind = self.project_type_key.as_ref()?;
        Some(has_customers(kind))
    }
}

impl From<RawProject> for Project {
    fn from(raw: RawProject) -> Self {
        Self {
            id: raw.id,
            key: raw.key,
            name: raw.name,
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
            is_internal: raw.jsd_public == Some(false),
        }
    }
}

impl From<RawTransition> for Transition {
    fn from(raw: RawTransition) -> Self {
        let has_unknown_form = raw.has_screen && raw.fields.is_none();
        let mut required = raw.fields.unwrap_or_default();
        required.retain(|_, field| field.required && !field.has_default_value);
        let resolutions: Option<Vec<_>> = required.remove("resolution").map(|field| {
            let values = field.allowed_values.into_iter();
            values
                .filter_map(|value| serde_json::from_value(value).ok())
                .collect()
        });
        let has_no_choice = resolutions.as_ref().is_some_and(Vec::is_empty);
        Self {
            id: raw.id,
            to: raw.to.into(),
            needs_input: !required.is_empty() || has_no_choice,
            resolutions: resolutions.unwrap_or_default(),
            has_unknown_form,
        }
    }
}

/// Different ways can lead to the same status. The one that asks for the least is the best.
fn transitions(raw: Vec<RawTransition>) -> Vec<Transition> {
    let effort = |transition: &Transition| {
        (
            transition.needs_input,
            transition.has_unknown_form,
            !transition.resolutions.is_empty(),
        )
    };
    let mut transitions: Vec<Transition> = Vec::new();
    for raw in raw {
        let new = Transition::from(raw);
        match transitions
            .iter_mut()
            .find(|known| known.to.id == new.to.id)
        {
            Some(known) if effort(&new) < effort(known) => *known = new,
            Some(_) => {}
            None => transitions.push(new),
        }
    }
    transitions
}

impl RawIssue {
    /// For an answer that was asked for everything. What is missing in it is empty.
    pub(super) fn with_details(self) -> IssueDetails {
        let mut details = IssueDetails::from(self);
        details.details_from = Some(details.issue.updated);
        details.transitions.get_or_insert_default();
        details
    }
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
                    has_customers: fields.project.as_ref().and_then(RawProject::has_customers),
                    project: fields.project.map(Project::from),
                },
                is_complete: true,
            },
            details_from: None,
            description: fields.description,
            transitions: raw.transitions.map(transitions),
            comment_count: fields.comment.as_ref().map_or(0, |page| page.total),
            comments: fields
                .comment
                .into_iter()
                .flat_map(|page| page.comments)
                .map(Comment::from)
                .collect(),
        }
    }
}
