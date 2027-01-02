use serde_json::{Value, json};
use wiremock::{Request, ResponseTemplate};

use super::{FakeIssue, FakeJira, PROJECT, ok, page, refused};

/// A release of `PROJECT` with everything that Fettle can set.
pub fn release(id: u64, name: &str) -> Value {
    json!({ "id": id.to_string(), "projectId": PROJECT, "name": name, "released": false, "archived": false })
}

fn is_in(issue: &FakeIssue, id: &str) -> bool {
    let versions = issue.fields["fixVersions"].as_array();
    versions.is_some_and(|versions| versions.iter().any(|version| version["id"] == id))
}

impl FakeJira {
    /// The issues with this fix version. `None` when the search is about something else.
    pub(super) fn search_release(&self, issue: &FakeIssue, jql: &str) -> Option<bool> {
        let (_, rest) = jql.split_once("fixVersion = ")?;
        let id = rest.split([' ', ')']).next().unwrap();
        let is_open = issue.status != "3" || !jql.contains("resolution = EMPTY");
        let is_new = issue.changed || !jql.contains("updated >= -");
        Some(is_in(issue, id) && is_open && is_new)
    }

    /// The releases of a project, each with its number of issues.
    pub(super) fn list_releases(&self) -> ResponseTemplate {
        let releases = self.releases.iter().map(|release| {
            let id = release["id"].as_str().unwrap();
            let count = |status: &str| {
                let issues = self.issues.iter().filter(|issue| is_in(issue, id));
                issues.filter(|issue| issue.status == status).count()
            };
            let mut release = release.clone();
            release["issuesStatusForFixVersion"] = json!({
                "unmapped": 0, "toDo": count("1"), "inProgress": count("2"), "done": count("3"),
            });
            release
        });
        page(releases.collect())
    }

    pub(super) fn answer_release(&mut self, path: &str, request: &Request) -> ResponseTemplate {
        if self.refuses_edits {
            return refused("You must have project admin rights.");
        }
        let body = || -> Value { serde_json::from_slice(&request.body).unwrap() };
        let parts: Vec<_> = path.split('/').filter(|part| !part.is_empty()).collect();
        match (request.method.as_str(), &parts[..]) {
            ("POST", []) => {
                let mut created = release(self.releases.len() as u64 + 100, "");
                merge(&mut created, body());
                self.releases.push(created.clone());
                ResponseTemplate::new(201).set_body_json(created)
            }
            ("PUT", [id]) => {
                let mut body = body();
                let other = body.as_object_mut().unwrap().remove("moveUnfixedIssuesTo");
                if let Some(other) = other {
                    let other = other.as_str().unwrap().rsplit('/').next().unwrap();
                    self.move_issues(id, Some(other), |issue| issue.status != "3");
                }
                let release = self
                    .releases
                    .iter_mut()
                    .find(|release| release["id"] == *id);
                let release = release.unwrap();
                merge(release, body);
                ok(release.clone())
            }
            ("POST", [id, "removeAndSwap"]) => {
                let other = body()["moveFixIssuesTo"].as_u64().map(|id| id.to_string());
                self.move_issues(id, other.as_deref(), |_| true);
                self.releases.retain(|release| release["id"] != *id);
                ResponseTemplate::new(204)
            }
            ("GET", [id, "unresolvedIssueCount"]) => {
                let issues = self.issues.iter().filter(|issue| is_in(issue, id));
                let open = issues.filter(|issue| issue.status != "3").count();
                ok(json!({ "issuesUnresolvedCount": open }))
            }
            (method, _) => panic!("unexpected {method} version{path}"),
        }
    }

    fn move_issues(&mut self, from: &str, to: Option<&str>, is_moved: impl Fn(&FakeIssue) -> bool) {
        for issue in &mut self.issues {
            if is_in(issue, from) && is_moved(issue) {
                issue.fields["fixVersions"] = to
                    .iter()
                    .map(|id| json!({ "id": id, "name": id }))
                    .collect();
                issue.changed = true;
                issue.version += 1;
            }
        }
    }
}

fn merge(release: &mut Value, changes: Value) {
    let Value::Object(changes) = changes else {
        panic!("{changes}")
    };
    release.as_object_mut().unwrap().extend(changes);
}
