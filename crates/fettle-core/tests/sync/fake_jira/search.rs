//! How the simulated Jira answers a search.

use serde_json::{Value, json};
use wiremock::Request;

use super::{FakeIssue, FakeJira, ME, PROJECT, SPRINT_FIELD, issue::full};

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
        if jql.contains("creator = ") {
            return self.search_created(jql);
        }
        assert!(self.has_sprint_field || !jql.contains("sprint"), "{jql}");
        let is_active =
            |sprint: Option<u64>| sprint.is_some_and(|id| self.active_sprints.contains(&id));
        let matches = |issue: &&FakeIssue| {
            if let Some(ids) = jql.strip_prefix("id in (") {
                let mut ids = ids.trim_end_matches(')').split(',');
                return ids.any(|id| id == issue.id.to_string());
            }
            if jql.starts_with("text ~") {
                return true;
            }
            // The inbox.
            if jql.starts_with("project in (") {
                return issue.changed && jql.contains(&issue.project.to_string());
            }
            if jql.contains("reporter = currentUser()") {
                let is_mentioned = || {
                    let texts = json!([issue.comments, issue.fields["description"]]);
                    jql.contains("text ~") && texts.to_string().contains("mention")
                };
                return issue.changed
                    && (issue.assignee.as_deref() == Some(ME)
                        || issue.fields["reporter"]["accountId"] == ME
                        || (issue.is_watched && jql.contains("watcher"))
                        || is_mentioned());
            }
            // Boards and projects.
            if jql.contains("project = ") || jql.contains("filter = ") {
                let is_in = |what: &str, id: u64| {
                    !jql.contains(what) || jql.contains(&format!("{what}{id} "))
                };
                return is_in("project = ", issue.project)
                    && (!jql.contains("filter = ") || issue.project == PROJECT)
                    && (!jql.contains("sprint = ")
                        || issue
                            .sprint
                            .is_some_and(|id| jql.contains(&format!("sprint = {id}"))))
                    && has_status(jql, &issue.status)
                    && (issue.changed || !jql.contains("updated >= -"));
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
        let mut found: Vec<Value> = outdated
            .chain(current)
            .filter(matches)
            .map(|issue| match fields.as_str() {
                "id" => json!({ "id": issue.id.to_string() }),
                SPRINT_FIELD => json!({ "fields": { SPRINT_FIELD: [
                    { "id": issue.sprint, "state": "active" },
                    { "id": 1, "state": "closed" },
                ] } }),
                _ => for_list(issue, true, self.asks_for_resolution),
            })
            .collect();
        let most: usize = query("maxResults")[0].parse().unwrap();
        let is_last = found.len() <= most;
        found.truncate(most);
        if fields.contains("description") {
            self.full_searches.push(jql.clone());
        }
        let next = (!is_last).then_some("next");
        json!({ "issues": found, "isLast": is_last, "nextPageToken": next })
    }

    pub(super) fn is_gone(&self, request: &Request) -> bool {
        let jql = request.url.query_pairs().find(|(name, _)| name == "jql");
        let (Some(gone), Some((_, jql))) = (self.gone_project, jql) else {
            return false;
        };
        let projects = jql.strip_prefix("project in (");
        projects
            .and_then(|rest| rest.split(')').next())
            .is_some_and(|ids| ids.split(',').any(|id| id == gone.to_string()))
    }

    /// One change on every page.
    pub(super) fn history(&mut self, request: &Request) -> Value {
        let body: Value = serde_json::from_slice(&request.body).unwrap();
        assert!(body["fieldIds"].as_array().unwrap().len() <= 10);
        let ids = body["issueIdsOrKeys"].as_array().unwrap();
        let changes: Vec<_> = self
            .issues
            .iter()
            .filter(|issue| ids.contains(&json!(issue.id.to_string())))
            .flat_map(|issue| issue.history.iter().map(|change| (issue.id, change)))
            .collect();
        let page = body["nextPageToken"]
            .as_str()
            .map_or(0, |token| token.parse().unwrap());
        let logs = changes
            .get(page)
            .map(|(id, change)| json!({ "issueId": id.to_string(), "changeHistories": [change] }));
        let next = (page + 1 < changes.len()).then(|| (page + 1).to_string());
        json!({ "issueChangeLogs": Vec::from_iter(logs), "nextPageToken": next })
    }

    /// The fields of a list for single issues, which are never outdated.
    pub(super) fn bulk(&mut self, request: &Request) -> Value {
        let body: Value = serde_json::from_slice(&request.body).unwrap();
        let ids = body["issueIdsOrKeys"].as_array().unwrap();
        assert!(ids.len() <= 100);
        self.loaded
            .extend(ids.iter().map(|id| id.as_str().unwrap().to_owned()));
        let with_transitions = body["expand"][0] == "transitions";
        let issues = self.issues.iter();
        let found: Vec<_> = issues
            .filter(|issue| ids.contains(&json!(issue.id.to_string())))
            .map(|issue| {
                let mut body = for_list(issue, with_transitions, self.asks_for_resolution);
                let fields = body["fields"].as_object_mut().unwrap();
                fields.remove("comment");
                fields.remove("description");
                body
            })
            .collect();
        json!({ "issues": found })
    }
}

/// Whether the search asks for this status, or for none at all.
fn has_status(jql: &str, status: &str) -> bool {
    let Some((_, statuses)) = jql.split_once("status in (") else {
        return true;
    };
    let (statuses, _) = statuses.split_once(')').unwrap();
    statuses.split(',').any(|id| id == status)
}

/// Unlike a request for a single issue, this does not explain the forms of status changes.
fn for_list(issue: &FakeIssue, with_transitions: bool, asks_for_resolution: bool) -> Value {
    let mut body = full(issue, asks_for_resolution);
    if !with_transitions {
        body.as_object_mut().unwrap().remove("transitions");
    }
    for transition in body["transitions"].as_array_mut().into_iter().flatten() {
        transition.as_object_mut().unwrap().remove("fields");
    }
    body
}
