use serde::Deserialize;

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
    let response: SearchResponse = serde_json::from_str(json)?;
    Ok(response.issues.into_iter().map(Issue::from).collect())
}

// The structs below mirror Jira's nested JSON.

#[derive(Deserialize)]
struct SearchResponse {
    issues: Vec<RawIssue>,
}

#[derive(Deserialize)]
struct RawIssue {
    key: String,
    fields: RawFields,
}

#[derive(Deserialize)]
struct RawFields {
    summary: String,
    status: Named,
    priority: Option<Named>,
}

#[derive(Deserialize)]
struct Named {
    name: String,
}

impl From<RawIssue> for Issue {
    fn from(raw: RawIssue) -> Self {
        Self {
            key: raw.key,
            summary: raw.fields.summary,
            status: raw.fields.status.name,
            priority: raw.fields.priority.map(|priority| priority.name),
        }
    }
}
