/// A Jira issue, reduced to the fields Fettle shows in a list.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Issue {
    pub key: String,
    pub summary: String,
    pub status: String,
    /// `None` when Jira sends `null` or leaves the field out.
    pub priority: Option<String>,
}
