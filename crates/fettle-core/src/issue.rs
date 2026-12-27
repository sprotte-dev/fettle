/// A Jira issue, reduced to the fields Fettle shows in a list.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Issue {
    pub key: String,
    pub summary: String,
    pub status: String,
    /// `None` when Jira sends `null` or leaves the field out.
    pub priority: Option<String>,
}

/// Turns the JSON body of `/rest/api/3/search/jql` into issues.
pub fn parse_issues(json: &str) -> Result<Vec<Issue>, serde_json::Error> {
    todo!("parse {} bytes of JSON", json.len())
}
