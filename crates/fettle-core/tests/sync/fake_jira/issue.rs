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
        let has_customers = self.has_customers;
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
            // Jira always names the project.
            let project = &mut body["fields"]["project"];
            if project.is_null() {
                let kind = if has_customers {
                    "service_desk"
                } else {
                    "software"
                };
                *project =
                    json!({ "id": "10", "key": "DEMO", "name": "Demo", "projectTypeKey": kind });
            }
            if let Some(transitions) = body["transitions"].as_array_mut() {
                transitions.retain(|way| way["to"]["id"].as_str() != self.forbidden_status);
            }
            return ok(body);
        }
        if let Some(refusal) = self.refusal {
            return ResponseTemplate::new(400).set_body_json(if what == "internal comment" {
                json!({ "errorMessage": refusal, "i18nErrorMessage": {} })
            } else {
                json!({ "errorMessages": [], "errors": { "field": refusal } })
            });
        }
        if what == "internal comment" && self.has_no_requests {
            return ResponseTemplate::new(404)
                .set_body_json(json!({ "errorMessage": "No such request" }));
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
            // Takes only plain text, and no properties.
            "internal comment" => {
                assert_eq!(body["public"], false);
                assert_eq!(body.as_object().unwrap().len(), 2);
                let id = format!("c{}", issue.comments.len());
                issue.comments.push(json!({
                    "body": { "type": "doc", "version": 1, "content": [body["body"]] },
                    "properties": [internal()],
                }));
                answer =
                    ResponseTemplate::new(201).set_body_json(json!({ "id": id, "public": false }));
            }
            _ if what.starts_with("comment/c") => {
                if let Some(status) = self.formatting_error {
                    return ResponseTemplate::new(status)
                        .set_body_json(json!({ "errorMessages": ["Not allowed"] }));
                }
                let index: usize = what.trim_start_matches("comment/c").parse().unwrap();
                issue.comments[index] = body;
                answer = ok(comments(issue)["comments"][index].clone());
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
            let properties = comment["properties"].as_array();
            let is_internal = properties.is_some_and(|all| all.contains(&internal()));
            json!({
                "id": id.unwrap_or_else(|| format!("c{index}").into()),
                "author": user(comment["by"].as_str().unwrap_or(ME)),
                "created": comment["created"].as_str().unwrap_or(TIME),
                "updated": comment["updated"],
                "body": comment["body"],
                "properties": comment["properties"],
                "jsdPublic": !is_internal,
            })
        })
        .collect();
    json!({ "total": comments.len(), "comments": comments })
}

fn internal() -> Value {
    json!({ "key": "sd.public.comment", "value": { "internal": true } })
}
