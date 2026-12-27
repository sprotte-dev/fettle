use jiff::Timestamp;
use serde::Serialize;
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
    /// The name in the user's language. Use `status_category` for decisions.
    pub status: String,
    pub status_category: StatusCategory,
    /// `None` when Jira sends `null` or leaves the field out.
    pub priority: Option<String>,
    pub assignee: Option<String>,
    pub updated: Timestamp,
    /// Assigned to the user.
    pub is_mine: bool,
    /// Part of a running sprint that also contains an issue of the user.
    pub in_sprint: bool,
}

/// An issue with everything its own page shows.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct IssueDetails {
    #[serde(flatten)]
    pub issue: Issue,
    /// Rich text in the Atlassian Document Format.
    pub description: Option<Value>,
}

/// Jira sorts every status, including custom ones, into one of these.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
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

    pub(crate) fn jira_key(self) -> &'static str {
        match self {
            Self::ToDo => "new",
            Self::InProgress => "indeterminate",
            Self::Done => "done",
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
            status: "To Do".into(),
            status_category: StatusCategory::ToDo,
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
