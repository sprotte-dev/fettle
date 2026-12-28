//! How the simulated Jira sends and receives files, and links issues.

use serde_json::{Value, json};
use wiremock::{Request, ResponseTemplate};

use super::{FakeJira, ME, TIME, ok, refused, status_json, user};

impl FakeJira {
    pub(super) fn answer_file(&self, path: &str) -> ResponseTemplate {
        let (what, id) = path.split_once('/').unwrap_or((path, ""));
        if what == "meta" {
            return ok(json!({ "enabled": true, "uploadLimit": self.upload_limit }));
        }
        let Some((_, media_id)) = self.media.iter().find(|(known, _)| *known == id) else {
            return ResponseTemplate::new(404)
                .set_body_json(json!({ "errorMessages": ["The attachment does not exist"] }));
        };
        let address = format!("{}/file/{media_id}/{what}?token=a", self.file_server);
        ResponseTemplate::new(303).insert_header("Location", address)
    }

    pub(super) fn receive_file(&mut self, id: &str, request: &Request) -> ResponseTemplate {
        assert_eq!(request.headers["X-Atlassian-Token"], "no-check");
        if let Some(refusal) = self.refusal {
            return refused(refusal);
        }
        let body = String::from_utf8_lossy(&request.body);
        let part = |start: &str, end: &str| {
            let (_, rest) = body.split_once(start).unwrap();
            rest.split_once(end).unwrap().0.to_owned()
        };
        let issue = self.issues.iter_mut().find(|i| i.id.to_string() == id);
        let issue = issue.unwrap();
        let fields = issue.fields.as_object_mut().unwrap();
        let attachments = fields.entry("attachment").or_insert(json!([]));
        attachments.as_array_mut().unwrap().push(json!({
            "id": "new",
            "filename": part("filename=\"", "\""),
            "mimeType": part("Content-Type: ", "\r\n"),
            "size": part("\r\n\r\n", "\r\n--").len(),
            "author": user(ME),
            "created": TIME,
        }));
        issue.changed = true;
        issue.version += 1;
        if self.loses_responses {
            ResponseTemplate::new(504)
        } else {
            ok(attachments.clone())
        }
    }

    pub(super) fn answer_link(&mut self, path: &str, request: &Request) -> ResponseTemplate {
        if path == "Type" {
            return ok(json!({ "issueLinkTypes": [link_type()] }));
        }
        if let Some(id) = path.strip_prefix('/') {
            if let Some(refusal) = self.refusal {
                return ResponseTemplate::new(404)
                    .set_body_json(json!({ "errorMessages": [refusal] }));
            }
            let mut is_known = false;
            for issue in &mut self.issues {
                let links = issue.fields["issuelinks"].as_array_mut();
                for links in links.into_iter() {
                    let before = links.len();
                    links.retain(|link| link["id"] != id);
                    is_known |= links.len() < before;
                }
            }
            return if is_known {
                ResponseTemplate::new(204)
            } else {
                ResponseTemplate::new(404)
                    .set_body_json(json!({ "errorMessages": ["No such link"] }))
            };
        }
        self.new_links
            .push(serde_json::from_slice(&request.body).unwrap());
        ResponseTemplate::new(201)
    }
}

pub fn attachment(id: &str, name: &str) -> Value {
    json!({
        "id": id,
        "filename": name,
        "mimeType": "image/png",
        "size": 3,
        "author": user(ME),
        "created": TIME,
    })
}

fn link_type() -> Value {
    json!({ "id": "1", "name": "Blocks", "inward": "is blocked by", "outward": "blocks" })
}

/// A link on the page of an issue that blocks this one.
pub fn blocks(id: &str, issue_id: u64) -> Value {
    json!({ "id": id, "type": link_type(), "outwardIssue": {
        "id": issue_id.to_string(),
        "key": format!("DEMO-{issue_id}"),
        "fields": { "summary": "Another one", "status": status_json("1") },
    } })
}
