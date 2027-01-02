use serde_json::{Value, json};
use wiremock::{Request, ResponseTemplate};

use super::{
    FakeIssue, FakeJira, ME, PROJECT, SPRINT_FIELD, expands, issue::full, ok, param, refused,
};

/// How many comments the search sends with an issue.
const LATEST_COMMENTS: usize = 20;

impl FakeJira {
    pub(super) fn answer_search(&mut self, request: &Request) -> ResponseTemplate {
        if self.fails_to_search {
            return ResponseTemplate::new(503);
        }
        let jql = param(request, "jql").unwrap();
        if self.has_no_watching && jql.contains("watcher") {
            return refused("Field 'watcher' does not exist.");
        }
        if self.unsearchable.is_some_and(|field| jql.contains(field)) {
            return refused("The field is not searchable.");
        }
        if self.is_gone(&jql) {
            return refused("The value does not exist for 'project'.");
        }
        if let Some(answer) = self.search_filter(&jql) {
            return answer;
        }
        if jql.contains("creator = ") {
            assert_eq!(
                param(request, "properties").as_deref(),
                Some("dev.sprotte.fettle")
            );
            return ok(self.search_created(&jql));
        }
        ok(self.search(request, &jql))
    }

    fn search(&mut self, request: &Request, jql: &str) -> Value {
        let fields = param(request, "fields").unwrap();
        let with_transitions = expands(request, "transitions");
        let reconciled: Vec<_> = request
            .url
            .query_pairs()
            .filter(|(name, _)| name == "reconcileIssues")
            .map(|(_, id)| id.into_owned())
            .collect();
        let user = self.user.unwrap_or(ME);
        let sprints = sprint_ids(jql);
        assert!(self.has_sprint_field || !jql.contains("sprint"), "{jql}");
        let is_active =
            |sprint: Option<u64>| sprint.is_some_and(|id| self.active_sprints.contains(&id));
        let matches = |issue: &&FakeIssue| {
            if fields.starts_with("*all") && self.missing_details == Some(issue.id) {
                return false;
            }
            if let Some(ids) = jql.strip_prefix("id in (") {
                let mut ids = ids.trim_end_matches(')').split(',');
                return ids.any(|id| id == issue.id.to_string());
            }
            let is_mentioned = || {
                let texts = json!([issue.comments, issue.fields["description"]]);
                texts.to_string().contains("mention")
            };
            if jql.starts_with("text ~ currentUser()") {
                return issue.changed && is_mentioned();
            }
            if jql.starts_with("text ~") {
                let is_in = |project| jql.contains(&format!("project = {project} "));
                return !jql.contains("project = ") || is_in(issue.project);
            }
            if let Some(is_in_release) = self.search_release(issue, jql) {
                return is_in_release;
            }
            // The inbox.
            if jql.starts_with("project in (") {
                return issue.changed && jql.contains(&issue.project.to_string());
            }
            if jql.contains("cf[") {
                let names_user = |(id, value): (&String, &Value)| {
                    let number = id.strip_prefix("customfield_").unwrap_or_default();
                    jql.contains(&format!("cf[{number}] = currentUser()"))
                        && value.to_string().contains(&format!("\"{user}\""))
                };
                return issue.changed && issue.fields.as_object().unwrap().iter().any(names_user);
            }
            if jql.contains("reporter = currentUser()") {
                return issue.changed
                    && (issue.assignee.as_deref() == Some(user)
                        || issue.fields["reporter"]["accountId"] == user
                        || (issue.is_watched && jql.contains("watcher"))
                        || (jql.contains("text ~") && is_mentioned()));
            }
            // Boards and projects.
            if jql.contains("project = ") || jql.contains("filter = ") {
                let is_in = |what: &str, id: u64| {
                    !jql.contains(what) || jql.contains(&format!("{what}{id} "))
                };
                return is_in("project = ", issue.project)
                    && (!jql.contains("filter = ") || issue.project == PROJECT)
                    && (sprints.is_empty()
                        || issue.sprint.is_some_and(|id| sprints.contains(&id)))
                    && has_status(jql, &issue.status)
                    && (issue.changed || !jql.contains("updated >= -"));
            }
            let is_mine = issue.assignee.as_deref() == Some(user);
            let in_scope = if jql.contains("openSprints()") {
                is_mine && is_active(issue.sprint)
            } else {
                let by_sprint =
                    is_active(issue.sprint) && issue.sprint.is_some_and(|id| sprints.contains(&id));
                (jql.contains("assignee = currentUser()") && is_mine) || by_sprint
            };
            in_scope && (issue.changed || !jql.contains("updated >= -"))
        };
        let is_outdated = |issue: &&FakeIssue| {
            self.outdated.is_some() && !reconciled.contains(&issue.id.to_string())
        };
        let outdated = self.outdated.iter().flatten().filter(is_outdated);
        let current = self.issues.iter().filter(|issue| !is_outdated(issue));
        let most: usize = param(request, "maxResults").unwrap().parse().unwrap();
        let start = param(request, "nextPageToken").map_or(0, |token| token.parse().unwrap());
        let mut matches = outdated.chain(current).filter(matches).skip(start);
        let found: Vec<Value> = matches
            .by_ref()
            .take(most)
            .map(|issue| match fields.as_ref() {
                "id" => json!({ "id": issue.id.to_string() }),
                SPRINT_FIELD => json!({ "fields": { SPRINT_FIELD: [
                    { "id": issue.sprint, "state": "active" },
                    { "id": 1, "state": "closed" },
                ] } }),
                _ => {
                    let mut body = for_list(issue, with_transitions, &self.form_of_done());
                    let comments = body["fields"]["comment"]["comments"].as_array_mut();
                    let comments = comments.unwrap();
                    comments.drain(..comments.len().saturating_sub(LATEST_COMMENTS));
                    body
                }
            })
            .collect();
        let next = matches.next().map(|_| (start + most).to_string());
        if fields.starts_with("*all") {
            self.full_searches.push(jql.to_owned());
        }
        let mut answer =
            json!({ "issues": found, "isLast": next.is_none(), "nextPageToken": next });
        self.describe_fields(|name| expands(request, name), &mut answer);
        answer
    }

    fn is_gone(&self, jql: &str) -> bool {
        let Some(gone) = self.gone_project else {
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
        let fields = body["fieldIds"].as_array();
        assert!(fields.is_none_or(|fields| (1..=10).contains(&fields.len())));
        let ids = body["issueIdsOrKeys"].as_array().unwrap();
        let changes: Vec<_> = self
            .issues
            .iter()
            .filter(|issue| ids.contains(&json!(issue.id.to_string())))
            .flat_map(|issue| {
                issue
                    .history
                    .iter()
                    .map(|change| (issue.id, change.clone()))
            })
            .filter_map(|(id, mut change)| {
                let items = change["items"].as_array_mut().unwrap();
                items.retain(|item| fields.is_none_or(|fields| fields.contains(&item["fieldId"])));
                (!items.is_empty()).then_some((id, change))
            })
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
    pub(super) fn bulk(&mut self, request: &Request) -> ResponseTemplate {
        let body: Value = serde_json::from_slice(&request.body).unwrap();
        let ids = body["issueIdsOrKeys"].as_array().unwrap();
        assert!(ids.len() <= 100);
        self.loaded
            .extend(ids.iter().map(|id| id.as_str().unwrap().to_owned()));
        let requested = body["fields"].as_array().unwrap();
        let expand = body["expand"].as_array().unwrap();
        let expands = |name: &str| expand.iter().any(|expanded| expanded == name);
        let with_transitions = expands("transitions");
        let issues = self.issues.iter();
        let found: Vec<_> = issues
            .filter(|issue| !self.is_logged_out && self.missing_details != Some(issue.id))
            .filter(|issue| self.breaks_at != Some(issue.id))
            .filter(|issue| ids.contains(&json!(issue.id.to_string())))
            .map(|issue| {
                let mut body = for_list(issue, with_transitions, &self.form_of_done());
                let fields = body["fields"].as_object_mut().unwrap();
                fields.retain(|name, _| requested.iter().any(|field| field == name));
                body
            })
            .collect();
        let broken = self.breaks_at.map(|id| id.to_string());
        if self.fails_to_retry && broken.as_ref().is_some_and(|id| *ids == [json!(id)]) {
            return ResponseTemplate::new(503);
        }
        let errors: Vec<_> = broken
            .filter(|id| ids.contains(&json!(id)))
            .map(|id| json!({ "id": id, "errorMessage": "Try again." }))
            .into_iter()
            .collect();
        let mut answer = json!({ "issues": found, "issueErrors": errors });
        self.describe_fields(expands, &mut answer);
        ok(answer)
    }
}

fn sprint_ids(jql: &str) -> Vec<u64> {
    if let Some((_, rest)) = jql.split_once("sprint in (") {
        let (ids, _) = rest.split_once(')').unwrap();
        return ids
            .split(',')
            .map(|id| id.trim().parse().unwrap())
            .collect();
    }
    jql.split("sprint = ")
        .skip(1)
        .map(|rest| rest.split([' ', ')']).next().unwrap().parse().unwrap())
        .collect()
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
fn for_list(issue: &FakeIssue, with_transitions: bool, form_of_done: &Value) -> Value {
    let mut body = full(issue, form_of_done);
    if !with_transitions {
        body.as_object_mut().unwrap().remove("transitions");
    }
    for transition in body["transitions"].as_array_mut().into_iter().flatten() {
        transition.as_object_mut().unwrap().remove("fields");
    }
    body
}
