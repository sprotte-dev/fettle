use jiff::Timestamp;
use serde::{Deserialize, Serialize};
use serde_json::Value;

/// A Jira issue, reduced to the fields Fettle shows in a list.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Issue {
    /// Jira's internal ID. It stays the same when an issue moves to another project, the key
    /// does not.
    pub id: String,
    pub key: String,
    pub summary: String,
    pub status: Status,
    /// `None` when Jira sends `null` or leaves the field out.
    pub priority: Option<String>,
    pub assignee: Option<Person>,
    pub updated: Timestamp,
    /// Assigned to the user.
    pub is_mine: bool,
    /// Part of a running sprint that also contains an issue of the user.
    pub in_sprint: bool,
}

/// An issue with everything its own page shows.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct IssueDetails {
    #[serde(flatten)]
    pub issue: Issue,
    /// Rich text in the Atlassian Document Format.
    pub description: Option<Value>,
    /// The status changes Jira allows.
    pub transitions: Vec<Transition>,
    /// The latest comments, oldest first. Jira's search sends at most 20.
    pub comments: Vec<Comment>,
    /// The number of all comments, including those that are not in `comments`.
    pub comment_count: u32,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Status {
    pub id: String,
    /// The name in the user's language. Use `category` for decisions.
    pub name: String,
    pub category: StatusCategory,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Person {
    pub id: String,
    pub name: String,
}

/// A way to change the status of an issue.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Transition {
    pub id: String,
    pub to: Status,
    /// Jira asks for more information first, which only works in the browser.
    pub needs_input: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Comment {
    pub id: String,
    /// `None` when Jira does not tell, for example for a deleted account.
    pub author: Option<String>,
    pub created: Timestamp,
    /// Rich text in the Atlassian Document Format.
    pub body: Value,
    /// Jira does not have it yet.
    pub is_waiting: bool,
}

/// Jira sorts every status, including custom ones, into one of these.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum StatusCategory {
    ToDo,
    InProgress,
    Done,
}

impl StatusCategory {
    pub(crate) fn from_jira_key(key: &str) -> Self {
        match key {
            "indeterminate" => Self::InProgress,
            "done" => Self::Done,
            // "new", or "undefined" for a status without a category.
            _ => Self::ToDo,
        }
    }
}

impl Issue {
    /// Whether every word of `query` appears in the key or summary, ignoring case.
    fn matches(&self, query: &str) -> bool {
        let text = format!("{} {}", self.key, self.summary).to_lowercase();
        query
            .to_lowercase()
            .split_whitespace()
            .all(|word| text.contains(word))
    }
}

/// Keeps the issues that match `query`. This runs in Rust because SQLite only ignores case for
/// ASCII letters, so "prüfung" would not find "PRÜFUNG".
pub fn search(mut issues: Vec<Issue>, query: &str) -> Vec<Issue> {
    issues.retain(|issue| issue.matches(query));
    issues
}

#[cfg(test)]
mod tests {
    use super::*;

    fn issue(key: &str, summary: &str) -> Issue {
        Issue {
            id: key.into(),
            key: key.into(),
            summary: summary.into(),
            status: Status {
                id: "1".into(),
                name: "To Do".into(),
                category: StatusCategory::ToDo,
            },
            priority: None,
            assignee: None,
            updated: Timestamp::UNIX_EPOCH,
            is_mine: true,
            in_sprint: false,
        }
    }

    #[test]
    fn finds_issues_by_every_word_in_key_and_summary() {
        let found = |query: &str| -> Vec<String> {
            let issues = vec![
                issue("DEMO-1", "Kettle does not whistle"),
                issue("DEMO-2", "Order more tea"),
                issue("SHOP-12", "PRÜFUNG der Rechnung"),
            ];
            search(issues, query)
                .into_iter()
                .map(|issue| issue.key)
                .collect()
        };

        assert_eq!(found("demo-2"), ["DEMO-2"]);
        assert_eq!(found("WHISTLE kettle"), ["DEMO-1"]);
        assert_eq!(found("demo tea"), ["DEMO-2"]);
        assert_eq!(found("prüfung"), ["SHOP-12"]);
        assert!(found("kettle tea").is_empty());
    }
}
