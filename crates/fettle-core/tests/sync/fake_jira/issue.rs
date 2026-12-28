//! How the simulated Jira shows and changes a single issue.

use serde_json::{Value, json};
use wiremock::ResponseTemplate;

use super::{FakeIssue, FakeJira, ME, STATUSES, TIME, ok, status_json, user};

impl FakeJira {
    pub(super) fn answer_issue(
        &mut self,
        id: &str,
        method: &str,
        what: &str,
        start: usize,
        body: Value,
    ) -> ResponseTemplate {
        let id = id.trim_start_matches("DEMO-");
        let Some(issue) = self.issues.iter_mut().find(|i| i.id.to_string() == id) else {
            return ResponseTemplate::new(404)
                .set_body_json(json!({ "errorMessages": ["Issue does not exist"], "errors": {} }));
        };
        if self.breaks_at == Some(issue.id) {
            return ResponseTemplate::new(500);
        }
        if method == "GET" {
            let mut body = if what == "comment" {
                let page = one_page(comments(issue), start);
                if self.loses_comments {
                    issue.comments.drain(..5);
                }
                page
            } else {
                full(issue, self.asks_for_resolution)
            };
            if let Some(transitions) = body["transitions"].as_array_mut() {
                transitions.retain(|way| way["to"]["id"].as_str() != self.forbidden_status);
            }
            return ok(body);
        }
        if let Some(refusal) = self.refusal {
            return ResponseTemplate::new(400)
                .set_body_json(json!({ "errorMessages": [], "errors": { "field": refusal } }));
        }
        let mut answer = ResponseTemplate::new(204);
        match what {
            // The transitions have the ID of their status with a "t" in front.
            "transitions" => {
                let transition = body["transition"]["id"].as_str().unwrap();
                issue.status = transition.trim_start_matches('t').into();
                let fields = issue.fields.as_object_mut().unwrap();
                fields.extend(body["fields"].as_object().cloned().unwrap_or_default());
            }
            "assignee" => issue.assignee = body["accountId"].as_str().map(str::to_owned),
            "comment" => {
                issue.comments.push(body);
                let comment = comments(issue)["comments"]
                    .as_array()
                    .unwrap()
                    .last()
                    .cloned();
                answer = ResponseTemplate::new(201).set_body_json(comment);
            }
            "" => {
                let fields = issue.fields.as_object_mut().unwrap();
                fields.extend(body["fields"].as_object().cloned().unwrap_or_default());
                // Fettle sends only the ID, Jira answers with the rest.
                if let Some(priority) = fields.get_mut("priority") {
                    priority["name"] = "High".into();
                }
                if let Some(parent) = fields.get_mut("parent") {
                    parent["key"] = format!("DEMO-{}", parent["id"].as_str().unwrap()).into();
                    parent["fields"] = json!({ "summary": "Kettle does not whistle" });
                }
                for change in body["update"]["labels"].as_array().into_iter().flatten() {
                    let labels = fields.entry("labels").or_insert(json!([]));
                    let labels = labels.as_array_mut().unwrap();
                    labels.retain(|label| *label != change["remove"]);
                    labels.extend(change.get("add").cloned());
                }
            }
            _ => panic!("unexpected change of {what}"),
        }
        issue.changed = true;
        issue.version += 1;
        if self.breaks_after_change {
            self.breaks_at = Some(issue.id);
        }
        if self.loses_responses {
            ResponseTemplate::new(504)
        } else {
            answer
        }
    }
}

pub(super) fn full(issue: &FakeIssue, asks_for_resolution: bool) -> Value {
    let transitions: Vec<_> = STATUSES
        .iter()
        .map(|(id, ..)| {
            let has_screen = asks_for_resolution && *id == "3";
            let fields = if has_screen {
                json!({
                    "resolution": {
                        "required": true,
                        "allowedValues": [{ "id": "7", "name": "Fixed" }],
                    },
                    "comment": { "required": false },
                })
            } else {
                json!({})
            };
            json!({
                "id": format!("t{id}"),
                "to": status_json(id),
                "hasScreen": has_screen,
                "fields": fields,
            })
        })
        .collect();
    let mut fields = json!({
        "summary": issue.summary,
        "status": status_json(&issue.status),
        "assignee": issue.assignee.as_deref().map(user),
        "updated": format!("2026-12-01T10:00:{:02}.000+0100", issue.version),
        "comment": comments(issue),
    });
    let others = issue.fields.as_object().unwrap().clone();
    fields.as_object_mut().unwrap().extend(others);
    json!({
        "id": issue.id.to_string(),
        "key": format!("DEMO-{}", issue.id),
        "fields": fields,
        "transitions": transitions,
    })
}

fn one_page(mut all: Value, start: usize) -> Value {
    let comments = all["comments"].as_array_mut().unwrap();
    comments.drain(..start);
    comments.truncate(100);
    all
}

fn comments(issue: &FakeIssue) -> Value {
    let comments: Vec<_> = issue
        .comments
        .iter()
        .enumerate()
        .map(|(index, comment)| {
            let id = comment.get("id").cloned();
            json!({
                "id": id.unwrap_or_else(|| format!("c{index}").into()),
                "author": user(ME),
                "created": TIME,
                "body": comment["body"],
                "properties": comment["properties"],
            })
        })
        .collect();
    json!({ "total": comments.len(), "comments": comments })
}
