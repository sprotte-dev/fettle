//! Changes the user makes in Fettle, from the key press until Jira has them.

use jiff::Timestamp;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

use crate::issue::{Issue, Person, Status};

/// What the user wants an issue to look like.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "field", content = "value", rename_all = "camelCase")]
pub enum Edit {
    Status(Status),
    /// `None` removes the assignee.
    Assignee(Option<Person>),
    /// A new comment in plain text.
    Comment(String),
}

impl Edit {
    /// What the issue has now in the field this edit is about. `None` for a comment, which
    /// replaces nothing.
    pub(crate) fn current(&self, issue: &Issue) -> Option<Self> {
        match self {
            Self::Status(_) => Some(Self::Status(issue.status.clone())),
            Self::Assignee(_) => Some(Self::Assignee(issue.assignee.clone())),
            Self::Comment(_) => None,
        }
    }

    fn is_same_field(&self, other: &Self) -> bool {
        match (self, other) {
            (Self::Status(_), Self::Status(_)) | (Self::Assignee(_), Self::Assignee(_)) => true,
            // Every comment stands for itself.
            _ => false,
        }
    }

    /// Compares by ID, because names can be renamed at any time.
    pub(crate) fn is_same_value(&self, other: Option<&Self>) -> bool {
        match (self, other) {
            (Self::Status(a), Some(Self::Status(b))) => a.id == b.id,
            (Self::Assignee(a), Some(Self::Assignee(b))) => {
                a.as_ref().map(|person| &person.id) == b.as_ref().map(|person| &person.id)
            }
            _ => false,
        }
    }

    /// Shows the edit on the issue. Comments are not part of it.
    pub(crate) fn apply_to(&self, issue: &mut Issue) {
        match self {
            Self::Status(status) => issue.status = status.clone(),
            Self::Assignee(assignee) => issue.assignee = assignee.clone(),
            Self::Comment(_) => {}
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
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RejectedChange {
    pub id: i64,
    pub issue_key: String,
    pub edit: Edit,
    #[serde(flatten)]
    pub rejection: Rejection,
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
