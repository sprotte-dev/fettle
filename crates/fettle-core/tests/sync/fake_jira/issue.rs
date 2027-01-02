use std::time::Duration;

use serde_json::{Value, json};
use wiremock::{Request, ResponseTemplate};

use super::{FakeIssue, FakeJira, ME, STATUSES, TIME, expands, ok, param, status_json, user};

const RESOLUTIONS: [(&str, &str); 2] = [("7", "Fixed"), ("8", "Duplicate")];

enum Write {
    Edit,
    Assign,
    Transition,
    Comment,
    InternalComment,
    /// Also changes only the text.
    Format(usize),
    Delete(usize),
    Watch(bool),
}

impl FakeJira {
    pub(super) fn answer_issue(
        &mut self,
        id: &str,
        suffix: &str,
        request: &Request,
    ) -> ResponseTemplate {
        let id = id.strip_prefix("DEMO-").unwrap_or(id);
        let method = request.method.as_str();
        let has_customers = self.has_customers;
        let form_of_done = self.form_of_done();
        let is_visible = !self.is_logged_out;
        let mut issues = self.issues.iter_mut().filter(|_| is_visible);
        let Some(issue) = issues.find(|i| i.id.to_string() == id) else {
            return ResponseTemplate::new(404)
                .set_body_json(json!({ "errorMessages": ["Issue does not exist"], "errors": {} }));
        };
        if self.breaks_at == Some(issue.id) || issue.id < self.breaks_below {
            return ResponseTemplate::new(500);
        }
        if method == "GET" {
            if suffix == "/comment" {
                let newest_first = param(request, "orderBy").as_deref() == Some("-created");
                let mut page = one_page(issue, request, newest_first);
                let total = page["total"].as_u64().unwrap() as usize;
                page["total"] = (total + self.hidden_comments).into();
                if self.loses_comments && !newest_first {
                    issue.comments.drain(..issue.comments.len().min(5));
                }
                return ok(page);
            }
            if let Some(id) = suffix.strip_prefix("/comment/") {
                return match place(issue, id) {
                    Some(index) => ok(comments(issue, false)["comments"][index].clone()),
                    None => no_comment(),
                };
            }
            assert_eq!(suffix, "");
            if param(request, "fields").as_deref() == Some("attachment") {
                return ok(json!({ "fields": { "attachment": issue.fields["attachment"] } }));
            }
            assert!(expands(request, "transitions"));
            assert!(expands(request, "transitions.fields"));
            let mut body = full(issue, &form_of_done);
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
            let is_locked = self.locked.contains(&issue.id);
            self.describe_fields(|name| expands(request, name), &mut body);
            if is_locked {
                body["editmeta"]["fields"] = json!({});
            }
            return ok(body);
        }
        if let Some((_, seconds)) = self.busy.filter(|(busy, _)| *busy == issue.id) {
            return ResponseTemplate::new(429)
                .insert_header("Retry-After", seconds.to_string())
                .insert_header("RateLimit-Reason", "jira-per-issue-on-write");
        }
        if let Some(body) = self.intercepts_changes {
            return ResponseTemplate::new(200).set_body_string(body);
        }
        let write = match (method, suffix) {
            ("PUT", "") => Write::Edit,
            ("PUT", "/assignee") => Write::Assign,
            ("POST", "/transitions") => Write::Transition,
            ("POST", "/comment") => Write::Comment,
            ("POST", "internal comment") => Write::InternalComment,
            ("POST", "/watchers") => {
                let user: Value = serde_json::from_slice(&request.body).unwrap();
                assert_eq!(user, self.user.unwrap_or(ME));
                Write::Watch(true)
            }
            ("DELETE", "/watchers") => {
                let user = param(request, "accountId");
                assert_eq!(user.as_deref(), Some(self.user.unwrap_or(ME)));
                Write::Watch(false)
            }
            (_, path) if let Some(id) = path.strip_prefix("/comment/") => {
                let Some(index) = place(issue, id) else {
                    return no_comment();
                };
                match method {
                    "PUT" => Write::Format(index),
                    "DELETE" => Write::Delete(index),
                    _ => panic!("unexpected {method}"),
                }
            }
            _ => panic!("unexpected {method} issue/{id}{suffix}"),
        };
        let mut body: Value = match write {
            Write::Delete(_) | Write::Watch(_) => json!({}),
            _ => serde_json::from_slice(&request.body).unwrap(),
        };
        assert!(body.is_object());
        let internal_comment = matches!(write, Write::InternalComment);
        if let Some(refusal) = self.refusal {
            return ResponseTemplate::new(400).set_body_json(if internal_comment {
                json!({ "errorMessage": refusal, "i18nErrorMessage": {} })
            } else {
                json!({ "errorMessages": [], "errors": { "field": refusal } })
            });
        }
        if internal_comment && self.has_no_requests {
            return ResponseTemplate::new(404)
                .set_body_json(json!({ "errorMessage": "No such request" }));
        }
        let mut answer = ResponseTemplate::new(204);
        match write {
            // The transitions have the ID of their status with a "t" in front.
            Write::Transition => {
                let transition = body["transition"]["id"].as_str().unwrap();
                let status = transition.strip_prefix('t').unwrap();
                assert!(STATUSES.iter().any(|(id, ..)| *id == status));
                issue.status = status.into();
                let fields = issue.fields.as_object_mut().unwrap();
                // An issue that is open again has no resolution.
                fields.remove("resolution");
                fields.extend(body["fields"].as_object().cloned().unwrap_or_default());
            }
            Write::Assign => {
                issue.assignee = match body.get("accountId").unwrap() {
                    Value::Null => None,
                    Value::String(id) => Some(id.clone()),
                    _ => panic!("expected an account ID or null"),
                };
            }
            Write::Comment => {
                if let Some(parent) = body["parentId"].as_str() {
                    let index: usize = parent.strip_prefix('c').unwrap().parse().unwrap();
                    let first = issue.comments.get(index);
                    if first.is_none_or(|first| first.get("parentId").is_some()) {
                        return ResponseTemplate::new(400)
                            .set_body_json(json!({ "errors": { "comment": "Parent not found" } }));
                    }
                    if self.publishes_replies {
                        body["properties"]
                            .as_array_mut()
                            .unwrap()
                            .retain(|p| *p != internal());
                    }
                }
                body["by"] = self.user.unwrap_or(ME).into();
                issue.comments.push(body);
                // Jira lets people watch what they comment on.
                issue.is_watched = true;
                let comment = comments(issue, false)["comments"]
                    .as_array()
                    .unwrap()
                    .last()
                    .cloned();
                answer = ResponseTemplate::new(201).set_body_json(comment);
            }
            // Takes only plain text, and no properties.
            Write::InternalComment => {
                assert!(body["body"].is_string());
                assert_eq!(body["public"], false);
                assert_eq!(body.as_object().unwrap().len(), 2);
                let id = format!("c{}", issue.comments.len());
                issue.comments.push(json!({
                    "by": self.user.unwrap_or(ME),
                    "body": { "type": "doc", "version": 1, "content": [body["body"]] },
                    "properties": [internal()],
                }));
                answer =
                    ResponseTemplate::new(201).set_body_json(json!({ "id": id, "public": false }));
            }
            Write::Format(index) => {
                if std::mem::take(&mut self.hangs_at_formatting) {
                    return ResponseTemplate::new(500).set_delay(Duration::from_secs(60));
                }
                if let Some(status) = self.formatting_error {
                    return ResponseTemplate::new(status)
                        .set_body_json(json!({ "errorMessages": ["Not allowed"] }));
                }
                let comment = &mut issue.comments[index];
                comment["body"] = body["body"].take();
                let mut properties = comment["properties"]
                    .as_array()
                    .cloned()
                    .unwrap_or_default();
                if self.publishes_before_edits {
                    properties.retain(|property| *property != internal());
                }
                // Jira keeps those that are not in the request.
                for new in body["properties"].as_array().into_iter().flatten() {
                    properties.retain(|property| property["key"] != new["key"]);
                    properties.push(new.clone());
                }
                comment["properties"] = properties.into();
                answer = ok(comments(issue, false)["comments"][index].clone());
            }
            Write::Delete(index) => {
                issue.delete_comment(index);
            }
            Write::Watch(is_watched) => issue.is_watched = is_watched,
            Write::Edit => {
                assert!(body["fields"].is_object() || body["update"].is_object());
                let fields = issue.fields.as_object_mut().unwrap();
                fields.extend(body["fields"].as_object().cloned().unwrap_or_default());
                // Fettle sends only the ID, Jira answers with the rest.
                if let Some(priority) = fields.get_mut("priority").filter(|v| v.is_object()) {
                    priority["name"] = "High".into();
                }
                if let Some(parent) = fields.get_mut("parent").filter(|v| v.is_object()) {
                    parent["key"] = format!("DEMO-{}", parent["id"].as_str().unwrap()).into();
                    parent["fields"] = json!({ "summary": "Kettle does not whistle" });
                }
                for (id, changes) in body["update"].as_object().into_iter().flatten() {
                    let values = fields.entry(id).or_insert(json!([]));
                    if values.is_null() {
                        *values = json!([]);
                    }
                    let values = values.as_array_mut().unwrap();
                    for change in changes.as_array().unwrap() {
                        let is_meant = |value: &Value| match change.get("remove") {
                            Some(Value::Object(remove)) => {
                                remove.iter().all(|(key, id)| value[key] == *id)
                            }
                            Some(remove) => value == remove,
                            None => false,
                        };
                        values.retain(|value| !is_meant(value));
                        values.extend(change.get("add").cloned());
                    }
                }
            }
        }
        let custom = self.custom_fields.iter().map(|(id, ..)| *id);
        for id in custom.chain(["reporter"]) {
            match issue.fields.get_mut(id) {
                Some(Value::Array(values)) => values.iter_mut().for_each(complete),
                Some(value) => complete(value),
                None => {}
            }
        }
        if let Some(resolution) = issue.fields.get_mut("resolution") {
            let name = RESOLUTIONS.iter().find(|(id, _)| resolution["id"] == *id);
            resolution["name"] = name.expect("a resolution of this site").1.into();
        }
        issue.changed = true;
        issue.version += 1;
        if let Some((left, _)) = &mut self.stops_after {
            *left -= 1;
        }
        if self.breaks_after_change {
            self.breaks_at = Some(issue.id);
        }
        if self.loses_responses {
            ResponseTemplate::new(504)
        } else if self.replaces_answers {
            ok(json!({}))
        } else {
            answer
        }
    }
}

/// Fettle sends only the ID of a person or an option, Jira answers with the rest.
fn complete(value: &mut Value) {
    if let Some(id) = value["accountId"].as_str() {
        *value = user(id);
    } else if value["id"].is_string() {
        value["value"] = format!("Option {}", value["id"].as_str().unwrap()).into();
    }
}

impl FakeJira {
    /// What finishing an issue shows. `null` when it does not ask for anything.
    pub(super) fn form_of_done(&self) -> Value {
        let mut form = self.asks_for_fields.clone();
        if self.asks_for_resolution {
            form["resolution"] = json!({
                "required": true,
                "allowedValues": RESOLUTIONS.map(|(id, name)| json!({ "id": id, "name": name })),
            });
            form["comment"] = json!({ "required": false });
        }
        form
    }
}

pub(super) fn full(issue: &FakeIssue, form_of_done: &Value) -> Value {
    let mut comments = comments(issue, false);
    for comment in comments["comments"].as_array_mut().unwrap() {
        comment.as_object_mut().unwrap().remove("parentId");
    }
    let transitions: Vec<_> = STATUSES
        .iter()
        .map(|(id, ..)| {
            let has_screen = *id == "3" && !form_of_done.is_null();
            let fields = if has_screen {
                form_of_done.clone()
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
        "comment": comments,
        // Someone else always does.
        "watches": { "watchCount": 1 + u32::from(issue.is_watched), "isWatching": issue.is_watched },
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

/// The comments with these IDs. Unlike those that come with an issue, they say what they reply to.
pub(super) fn listed_comments(issues: &[FakeIssue], request: &Request) -> Value {
    let body: Value = serde_json::from_slice(&request.body).unwrap();
    let ids = body["ids"].as_array().unwrap();
    let mut found = Vec::new();
    for issue in issues {
        let mut comments = comments(issue, false);
        found.append(comments["comments"].as_array_mut().unwrap());
    }
    found.retain(|comment| {
        let id = comment["id"].as_str().unwrap();
        ids.iter().any(|wanted| wanted.as_u64() == id.parse().ok())
    });
    json!({ "values": found })
}

fn one_page(issue: &FakeIssue, request: &Request, newest_first: bool) -> Value {
    let start: usize = param(request, "startAt").map_or(0, |value| value.parse().unwrap());
    let most: usize = param(request, "maxResults").map_or(100, |value| value.parse().unwrap());
    let mut all = comments(issue, expands(request, "properties"));
    let comments = all["comments"].as_array_mut().unwrap();
    if newest_first {
        comments.reverse();
    }
    comments.drain(..start.min(comments.len()));
    comments.truncate(most);
    all
}

fn comments(issue: &FakeIssue, with_properties: bool) -> Value {
    let comments: Vec<_> = issue
        .comments
        .iter()
        .enumerate()
        .map(|(index, comment)| {
            let id = comment.get("id").cloned();
            let properties = comment["properties"].as_array();
            let is_internal = properties.is_some_and(|all| all.contains(&internal()));
            let mut result = json!({
                "id": id.unwrap_or_else(|| format!("c{index}").into()),
                "author": user(comment["by"].as_str().unwrap_or(ME)),
                "created": comment["created"].as_str().unwrap_or(TIME),
                "updated": comment["updated"],
                "body": comment["body"],
                "jsdPublic": !is_internal,
            });
            if let Some(parent) = comment.get("parentId") {
                result["parentId"] = parent.clone();
            }
            if with_properties {
                result["properties"] = json!(properties.map_or(&[][..], Vec::as_slice));
            }
            result
        })
        .collect();
    json!({ "total": comments.len(), "comments": comments })
}

/// Where the comment is in the issue.
fn place(issue: &FakeIssue, id: &str) -> Option<usize> {
    let comments = comments(issue, false);
    let mut comments = comments["comments"].as_array().unwrap().iter();
    comments.position(|comment| comment["id"] == id)
}

fn no_comment() -> ResponseTemplate {
    ResponseTemplate::new(404)
        .set_body_json(json!({ "errorMessages": ["No such comment"], "errors": {} }))
}

impl FakeIssue {
    pub fn delete_comment(&mut self, index: usize) {
        for (index, comment) in self.comments.iter_mut().enumerate() {
            // The others keep the ID that they got from their place.
            if comment.get("id").is_none() {
                comment["id"] = format!("c{index}").into();
            }
        }
        self.comments.remove(index);
    }
}

fn internal() -> Value {
    json!({ "key": "sd.public.comment", "value": { "internal": true } })
}
