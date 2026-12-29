//! What others have done lately with the issues that concern the user.

use jiff::Timestamp;
use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::{
    change::readable_text,
    issue::{Comment, Issue, Person},
};

/// Of a comment, in characters.
const LONGEST_TEXT: usize = 240;

/// An issue with everything that has happened to it, oldest first.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct InboxItem {
    pub issue: Issue,
    pub events: Vec<Event>,
}

/// Something that someone else has done.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Event {
    /// Stays the same however often Fettle finds it.
    pub id: String,
    pub created: Timestamp,
    /// `None` when Jira does not tell.
    pub author: Option<Person>,
    /// Whether it is meant for the user, instead of only being good to know.
    pub is_for_user: bool,
    pub is_read: bool,
    #[serde(flatten)]
    pub news: News,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum News {
    /// A new issue.
    Created {
        assigns_user: bool,
        mentions_user: bool,
        /// A field for people that names the user from the start, such as a reviewer. Missing in
        /// events from older versions of Fettle.
        user_as: Option<String>,
    },
    Comment {
        comment_id: String,
        /// The beginning, without formatting.
        text: String,
        mentions_user: bool,
    },
    /// The description names the user now.
    Mentioned,
    Assigned {
        to: Option<String>,
        to_user: bool,
        from_user: bool,
    },
    /// Someone has entered the user in a field for people.
    Entered { field: String },
    Changed {
        field: ChangedField,
        /// `None` when it was empty. The description never says what was there.
        from: Option<String>,
        to: Option<String>,
    },
    /// The same for a field that the user has chosen for lists.
    FieldChanged {
        field: String,
        /// `None` when it is empty now or too complicated for one line.
        to: Option<String>,
    },
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum ChangedField {
    Status,
    Priority,
    Due,
    Summary,
    Description,
    Attachment,
    Sprint,
}

impl Event {
    /// `is_own` says whether the user works on the issue or has reported it.
    pub(crate) fn comment(comment: &Comment, user_id: &str, is_own: bool) -> Self {
        let mentions_user = mentions(&comment.body, user_id);
        Self {
            id: format!("comment:{}", comment.id),
            created: comment.created,
            author: comment.author.clone(),
            is_for_user: mentions_user || is_own,
            is_read: false,
            news: News::Comment {
                comment_id: comment.id.clone(),
                text: beginning(&readable_text(&comment.body)),
                mentions_user,
            },
        }
    }

    /// Like `comment`, but at the time of the last edit. `None` when the comment does not mention
    /// the user or was never edited. Only the store knows whether the edit has added the mention.
    pub(crate) fn edited_comment(comment: &Comment, user_id: &str) -> Option<Self> {
        let edited = comment.updated.filter(|time| *time > comment.created)?;
        mentions(&comment.body, user_id).then(|| Self {
            id: format!("edited:{}", comment.id),
            created: edited,
            ..Self::comment(comment, user_id, false)
        })
    }

    /// The ID of the comment, if an edit of it is the event.
    pub(crate) fn edited_comment_id(&self) -> Option<&str> {
        self.id.strip_prefix("edited:")
    }
}

impl News {
    /// Whether it is worth interrupting the user.
    pub(crate) fn is_urgent(&self) -> bool {
        match self {
            Self::Created {
                assigns_user,
                mentions_user,
                user_as,
            } => *assigns_user || *mentions_user || user_as.is_some(),
            Self::Comment { mentions_user, .. } => *mentions_user,
            Self::Mentioned | Self::Entered { .. } => true,
            Self::Assigned { to_user, .. } => *to_user,
            Self::Changed { .. } | Self::FieldChanged { .. } => false,
        }
    }
}

/// News that the user should learn about even while Fettle is in the background.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Alert {
    pub issue_id: String,
    pub key: String,
    pub summary: String,
    pub event: Event,
}

/// Whether a text in the Atlassian Document Format mentions the person.
pub(crate) fn mentions(node: &Value, person_id: &str) -> bool {
    let is_mention = node["type"] == "mention" && node["attrs"]["id"] == person_id;
    let children = node["content"].as_array();
    is_mention
        || children
            .into_iter()
            .flatten()
            .any(|child| mentions(child, person_id))
}

/// The start of a text in one line.
fn beginning(text: &str) -> String {
    let line = text.split_whitespace().collect::<Vec<_>>().join(" ");
    match line.char_indices().nth(LONGEST_TEXT) {
        Some((end, _)) => format!("{}…", line[..end].trim_end()),
        None => line,
    }
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

    #[test]
    fn reads_events_from_older_versions() {
        let saved = json!({ "kind": "created", "assignsUser": true, "mentionsUser": false });
        let news = News::Created {
            assigns_user: true,
            mentions_user: false,
            user_as: None,
        };
        assert_eq!(serde_json::from_value::<News>(saved).unwrap(), news);
    }

    #[test]
    fn finds_a_mention_at_any_depth() {
        let mention = json!({ "type": "mention", "attrs": { "id": "me", "text": "@Me" } });
        let text = json!({ "type": "doc", "content": [
            { "type": "bulletList", "content": [{ "type": "paragraph", "content": [mention] }] },
        ] });
        assert!(mentions(&text, "me"));
        assert!(!mentions(&text, "sam"));
        assert!(!mentions(&Value::Null, "me"));
    }
}
