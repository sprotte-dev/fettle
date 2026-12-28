//! Changes the user makes in Fettle, from the key press until Jira has them.

use std::{mem::discriminant, ops::Deref};

use jiff::{Timestamp, civil::Date};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

use crate::issue::{Issue, IssueDetails, Parent, Person, Priority, Resolution, Status};

/// What the user wants an issue to look like.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "field", content = "value", rename_all = "camelCase")]
pub enum Edit {
    Status(NewStatus),
    /// `None` removes the assignee.
    Assignee(Option<Person>),
    /// A new comment in plain text.
    Comment(String),
    Summary(String),
    /// Rich text in the Atlassian Document Format.
    Description(Option<Value>),
    Priority(Option<Priority>),
    Labels(LabelChange),
    Due(Option<Date>),
    Parent(Option<Parent>),
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct NewStatus {
    #[serde(flatten)]
    pub status: Status,
    /// Needed when the transition lists resolutions.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub resolution: Option<Resolution>,
}

impl From<Status> for NewStatus {
    fn from(status: Status) -> Self {
        Self {
            status,
            resolution: None,
        }
    }
}

impl Deref for NewStatus {
    type Target = Status;

    fn deref(&self) -> &Status {
        &self.status
    }
}

/// Only what the user has changed, so that labels added by others stay.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct LabelChange {
    pub added: Vec<String>,
    pub removed: Vec<String>,
}

impl Edit {
    /// What the issue has now in the field this edit is about. `None` for comments and labels,
    /// which replace nothing.
    pub(crate) fn current(&self, details: &IssueDetails) -> Option<Self> {
        let issue = &details.issue;
        Some(match self {
            Self::Status(_) => Self::Status(issue.status.clone().into()),
            Self::Assignee(_) => Self::Assignee(issue.assignee.clone()),
            Self::Summary(_) => Self::Summary(issue.summary.clone()),
            Self::Description(_) => Self::Description(details.description.clone()),
            Self::Priority(_) => Self::Priority(issue.priority.clone()),
            Self::Due(_) => Self::Due(issue.fields.due),
            Self::Parent(_) => Self::Parent(issue.fields.parent.clone()),
            Self::Comment(_) | Self::Labels(_) => return None,
        })
    }

    fn is_same_field(&self, other: &Self) -> bool {
        match self {
            // Every one of them stands for itself.
            Self::Comment(_) | Self::Labels(_) => false,
            _ => discriminant(self) == discriminant(other),
        }
    }

    /// Compares by ID, because names can be renamed at any time.
    pub(crate) fn is_same_value(&self, other: Option<&Self>) -> bool {
        match (self, other) {
            (Self::Status(a), Some(Self::Status(b))) => a.id == b.id,
            (Self::Assignee(a), Some(Self::Assignee(b))) => {
                a.as_ref().map(|person| &person.id) == b.as_ref().map(|person| &person.id)
            }
            (Self::Priority(a), Some(Self::Priority(b))) => {
                a.as_ref().map(|priority| &priority.id) == b.as_ref().map(|priority| &priority.id)
            }
            (Self::Parent(a), Some(Self::Parent(b))) => {
                a.as_ref().map(|parent| &parent.id) == b.as_ref().map(|parent| &parent.id)
            }
            (Self::Summary(a), Some(Self::Summary(b))) => a == b,
            (Self::Description(a), Some(Self::Description(b))) => a == b,
            (Self::Due(a), Some(Self::Due(b))) => a == b,
            _ => false,
        }
    }

    /// Whether Jira has the edit already.
    pub(crate) fn is_in(&self, details: &IssueDetails) -> bool {
        match self {
            Self::Labels(LabelChange { added, removed }) => {
                let labels = &details.issue.fields.labels;
                added.iter().all(|label| labels.contains(label))
                    && !removed.iter().any(|label| labels.contains(label))
            }
            _ => self.is_same_value(self.current(details).as_ref()),
        }
    }

    /// Whether the user wrote it. Such an edit is only thrown away when the user says so.
    pub(crate) fn is_text(&self) -> bool {
        matches!(
            self,
            Self::Summary(_) | Self::Description(_) | Self::Comment(_)
        )
    }

    /// Shows the edit on the issue. The description and comments are not part of it.
    pub(crate) fn apply_to(&self, issue: &mut Issue) {
        match self {
            Self::Status(new) => issue.status = new.status.clone(),
            Self::Assignee(assignee) => issue.assignee = assignee.clone(),
            Self::Summary(summary) => issue.summary = summary.clone(),
            Self::Priority(priority) => issue.priority = priority.clone(),
            Self::Due(due) => issue.fields.due = *due,
            Self::Parent(parent) => issue.fields.parent = parent.clone(),
            Self::Labels(LabelChange { added, removed }) => {
                let labels = &mut issue.fields.labels;
                labels.retain(|label| !removed.contains(label) && !added.contains(label));
                labels.extend(added.iter().cloned());
            }
            Self::Comment(_) | Self::Description(_) => {}
        }
    }

    /// Like `apply_to`, with the description. Comments need more than the edit.
    pub(crate) fn apply_to_details(&self, details: &mut IssueDetails) {
        self.apply_to(&mut details.issue);
        if let Self::Description(description) = self {
            details.description = description.clone();
        }
    }
}

/// An edit that Jira does not have yet.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Change {
    pub id: i64,
    /// The Jira account it was made with.
    pub account: String,
    pub issue_id: String,
    pub issue_key: String,
    pub edit: Edit,
    /// What the field contained when the user changed it. If Jira has something else by now,
    /// someone else was faster.
    pub before: Option<Edit>,
    /// Counts how often the user has replaced the edit.
    pub revision: i64,
    /// How often sending it failed. Unless this is 0, Jira may have it already.
    pub attempts: u32,
    pub created: Timestamp,
}

impl Change {
    /// Whether both set the same field of the same issue.
    pub(crate) fn is_about_the_same(&self, other: &Self) -> bool {
        self.issue_id == other.issue_id && self.edit.is_same_field(&other.edit)
    }

    /// Marks a comment in Jira, so that Fettle recognizes it after a lost response.
    pub(crate) fn mark(&self) -> String {
        format!("{}-{}", self.created.as_millisecond(), self.id)
    }
}

/// Why a change did not reach Jira.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Rejection {
    pub reason: String,
    /// Someone else changed the same field, so trying again would replace their change.
    pub is_conflict: bool,
    /// The status change only works together with a resolution.
    #[serde(default)]
    pub needs_resolution: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RejectedChange {
    pub id: i64,
    pub issue_id: String,
    pub issue_key: String,
    pub edit: Edit,
    /// See `Change`.
    pub before: Option<Edit>,
    #[serde(flatten)]
    pub rejection: Rejection,
}

/// The fields that take a while to write.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum DraftField {
    Summary,
    Description,
    Comment,
}

/// A text the user has not finished yet.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Draft {
    pub text: String,
    /// What the field contained when the user began to write. `None` for a comment.
    pub before: Option<Edit>,
}

/// Everything about unsent changes that the UI shows outside of the issues.
#[derive(Debug, Default, PartialEq, Eq, Serialize)]
pub struct Changes {
    /// The number of changes Fettle still has to send.
    pub waiting: usize,
    pub rejected: Vec<RejectedChange>,
}

/// Plain text in the Atlassian Document Format. An empty line starts a new paragraph.
pub(crate) fn document(text: &str) -> Value {
    let paragraph = |text: &str| {
        let lines = text.lines().map(|line| {
            // Jira does not accept empty text.
            (!line.is_empty()).then(|| json!({ "type": "text", "text": line }))
        });
        let mut content = Vec::new();
        for (index, line) in lines.enumerate() {
            if index > 0 {
                content.push(json!({ "type": "hardBreak" }));
            }
            content.extend(line);
        }
        json!({ "type": "paragraph", "content": content })
    };
    let paragraphs: Vec<_> = text.split("\n\n").map(paragraph).collect();
    json!({ "type": "doc", "version": 1, "content": paragraphs })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn turns_plain_text_into_paragraphs_and_lines() {
        let text = |text: &str| json!({ "type": "text", "text": text });
        let paragraph = |content: Value| json!({ "type": "paragraph", "content": content });

        assert_eq!(
            document("Order tea.\nAnd milk.\n\nThanks"),
            json!({ "type": "doc", "version": 1, "content": [
                paragraph(json!([text("Order tea."), { "type": "hardBreak" }, text("And milk.")])),
                paragraph(json!([text("Thanks")])),
            ] })
        );
    }
}
