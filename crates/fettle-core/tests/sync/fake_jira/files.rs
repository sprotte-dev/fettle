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
            return no_attachment();
        };
        let address = format!("{}/file/{media_id}/{what}?token=a", self.file_server);
        ResponseTemplate::new(303).insert_header("Location", address)
    }

    pub(super) fn delete_file(&mut self, id: &str) -> ResponseTemplate {
        if let Some(refusal) = self.refusal {
            return refused(refusal);
        }
        for issue in &mut self.issues {
            let Some(files) = issue.fields["attachment"].as_array_mut() else {
                continue;
            };
            let before = files.len();
            files.retain(|file| file["id"] != id);
            if files.len() < before {
                issue.changed = true;
                issue.version += 1;
                let status = if self.loses_responses { 504 } else { 204 };
                return ResponseTemplate::new(status);
            }
        }
        no_attachment()
    }

    pub(super) fn receive_file(&mut self, id: &str, request: &Request) -> ResponseTemplate {
        assert_eq!(request.method, "POST");
        assert_eq!(request.headers["X-Atlassian-Token"], "no-check");
        // Reqwest sends one file part. Only its headers are text.
        let boundary = request.headers["Content-Type"]
            .to_str()
            .unwrap()
            .strip_prefix("multipart/form-data; boundary=")
            .unwrap();
        let data = request
            .body
            .strip_prefix(format!("--{boundary}\r\n").as_bytes())
            .unwrap()
            .strip_suffix(format!("\r\n--{boundary}--\r\n").as_bytes())
            .unwrap();
        let end = data
            .windows(4)
            .position(|bytes| bytes == b"\r\n\r\n")
            .unwrap();
        let headers = std::str::from_utf8(&data[..end]).unwrap();
        let file = &data[end + 4..];
        let disposition = headers
            .lines()
            .find(|line| line.starts_with("Content-Disposition:"))
            .unwrap();
        let filename = disposition
            .strip_prefix("Content-Disposition: form-data; name=\"file\"; filename=\"")
            .unwrap()
            .strip_suffix('"')
            .unwrap()
            .replace("\\\"", "\"")
            .replace("\\\\", "\\");
        let mime = headers
            .lines()
            .find_map(|line| line.strip_prefix("Content-Type: "))
            .unwrap();
        if let Some(refusal) = self.refusal {
            return refused(refusal);
        }
        let issue = self.issues.iter_mut().find(|i| i.id.to_string() == id);
        let issue = issue.unwrap();
        let fields = issue.fields.as_object_mut().unwrap();
        let attachments = fields.entry("attachment").or_insert(json!([]));
        attachments.as_array_mut().unwrap().push(json!({
            "id": "new",
            "filename": filename,
            "mimeType": mime,
            "size": file.len(),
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

    pub(super) fn answer_web_link(&mut self, id: &str, request: &Request) -> ResponseTemplate {
        if request.method == "GET" {
            return ok(self.web_links.clone().into());
        }
        if let Some(body) = self.intercepts_changes {
            return ResponseTemplate::new(200).set_body_string(body);
        }
        if let Some(refusal) = self.refusal {
            return refused(refusal);
        }
        if let Some(id) = id.strip_prefix('/') {
            assert_eq!(request.method, "DELETE");
            self.web_links
                .retain(|link| link["id"].as_u64() != id.parse().ok());
            return ResponseTemplate::new(if self.loses_responses { 504 } else { 204 });
        }
        assert_eq!(request.method, "POST");
        let mut link: Value = serde_json::from_slice(&request.body).unwrap();
        let mut known = self.web_links.iter_mut();
        match known.find(|known| known["globalId"] == link["globalId"]) {
            Some(known) => known["object"] = link["object"].clone(),
            None => {
                link["id"] = (self.web_links.len() + 1).into();
                self.web_links.push(link);
            }
        }
        if self.loses_responses {
            return ResponseTemplate::new(504);
        }
        ResponseTemplate::new(201).set_body_json(json!({ "id": 1 }))
    }

    pub(super) fn answer_link(&mut self, path: &str, request: &Request) -> ResponseTemplate {
        let method = request.method.as_str();
        if (method, path) == ("GET", "Type") {
            return ok(json!({ "issueLinkTypes": [link_type()] }));
        }
        if method == "DELETE"
            && let Some(id) = path.strip_prefix('/')
        {
            assert!(!id.is_empty() && !id.contains('/'));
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
        assert_eq!((method, path), ("POST", ""));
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

fn no_attachment() -> ResponseTemplate {
    ResponseTemplate::new(404)
        .set_body_json(json!({ "errorMessages": ["The attachment does not exist"] }))
}
