//! How the simulated Jira answers a search.

use serde_json::{Value, json};
use wiremock::Request;

use super::{FakeIssue, FakeJira, ME, SPRINT_FIELD, issue::full};

impl FakeJira {
    pub(super) fn search(&mut self, request: &Request) -> Value {
        let query = |name: &str| -> Vec<String> {
            let pairs = request.url.query_pairs();
            pairs
                .filter(|(key, _)| key == name)
                .map(|(_, value)| value.into_owned())
                .collect()
        };
        let (jql, fields) = (&query("jql")[0], &query("fields")[0]);
        let reconciled = query("reconcileIssues");
        assert!(self.has_sprint_field || !jql.contains("sprint"), "{jql}");
        let is_active =
            |sprint: Option<u64>| sprint.is_some_and(|id| self.active_sprints.contains(&id));
        let matches = |issue: &&FakeIssue| {
            if let Some(ids) = jql.strip_prefix("id in (") {
                let mut ids = ids.trim_end_matches(')').split(',');
                return ids.any(|id| id == issue.id.to_string());
            }
            let is_mine = issue.assignee.as_deref() == Some(ME);
            let in_scope = if jql.contains("openSprints()") {
                is_mine && is_active(issue.sprint)
            } else {
                let asked_for = |id: u64| jql.contains(&format!("sprint in ({id})"));
                let by_sprint = is_active(issue.sprint) && issue.sprint.is_some_and(asked_for);
                (jql.contains("assignee = currentUser()") && is_mine) || by_sprint
            };
            in_scope && (issue.changed || !jql.contains("updated >= -"))
        };
        let is_outdated = |issue: &&FakeIssue| {
            self.outdated.is_some() && !reconciled.contains(&issue.id.to_string())
        };
        let outdated = self.outdated.iter().flatten().filter(is_outdated);
        let current = self.issues.iter().filter(|issue| !is_outdated(issue));
        let found: Vec<Value> = outdated
            .chain(current)
            .filter(matches)
            .map(|issue| match fields.as_str() {
                "id" => json!({ "id": issue.id.to_string() }),
                SPRINT_FIELD => json!({ "fields": { SPRINT_FIELD: [
                    { "id": issue.sprint, "state": "active" },
                    { "id": 1, "state": "closed" },
                ] } }),
                _ => full(issue),
            })
            .collect();
        if fields.contains("summary") {
            self.full_searches.push(jql.clone());
        }
        json!({ "issues": found, "isLast": true })
    }
}
