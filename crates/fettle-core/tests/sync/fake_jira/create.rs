use serde_json::{Value, json};
use wiremock::{Request, ResponseTemplate};

use super::{FakeIssue, FakeJira, mine, ok, param};

impl FakeJira {
    /// Two types on two pages. A bug needs a field that Fettle does not know.
    pub(super) fn answer_createmeta(&self, path: &str, request: &Request) -> ResponseTemplate {
        let start: usize = param(request, "startAt").unwrap().parse().unwrap();
        let (name, all) = match path {
            "10/issuetypes" => (
                "issueTypes",
                vec![
                    json!({ "id": "1", "name": "Bug", "subtask": false, "hierarchyLevel": 0 }),
                    json!({ "id": "2", "name": "Sub-task", "subtask": true, "hierarchyLevel": -1 }),
                ],
            ),
            "10/issuetypes/1" => (
                "fields",
                vec![
                    field("summary", true, json!({})),
                    field(
                        "project",
                        true,
                        json!({ "allowedValues": [{
                            "id": "10", "key": "DEMO", "name": "Demo", "projectTypeKey": self.project_type,
                        }] }),
                    ),
                    field("issuetype", true, json!({})),
                    field("reporter", true, json!({})),
                    field("labels", true, json!({ "hasDefaultValue": true })),
                    field("description", true, json!({})),
                    field("environment", false, json!({})),
                    field("customfield_1", true, json!({ "hasDefaultValue": true })),
                    field("customfield_2", true, json!({})),
                    custom("customfield_3", "select", true),
                    custom("customfield_4", "multiuserpicker", false),
                    with_default(
                        custom("customfield_5", "select", true),
                        json!({ "self": "https://jira.example/1", "id": "1", "value": "Option 1" }),
                    ),
                    // Nobody should choose this option any more.
                    with_default(
                        custom("customfield_6", "select", true),
                        json!({ "id": "9", "value": "Option 9" }),
                    ),
                    field("duedate", false, json!({})),
                    with_default(
                        field(
                            "priority",
                            false,
                            json!({ "allowedValues": [{ "id": "2", "name": "High", "iconUrl": "" }] }),
                        ),
                        json!({ "id": "2", "name": "High", "iconUrl": "" }),
                    ),
                ],
            ),
            _ => panic!("unexpected create metadata path {path}"),
        };
        let page: Vec<_> = all.iter().skip(start).take(all.len().div_ceil(2)).collect();
        ok(json!({ name: page, "startAt": start, "total": all.len() }))
    }

    pub(super) fn create(&mut self, request: &Request) -> ResponseTemplate {
        if let Some(refusal) = self.refusal {
            return ResponseTemplate::new(400).set_body_json(json!({
                "errorMessages": ["Not today."], "errors": { "summary": refusal },
            }));
        }
        let body: Value = serde_json::from_slice(&request.body).unwrap();
        let id = self.issues.iter().map(|issue| issue.id).max().unwrap_or(0) + 1;
        let mut fields = body["fields"].clone();
        let assignee = fields["assignee"]["id"].as_str().map(str::to_owned);
        let project: u64 = fields["project"]["id"].as_str().unwrap().parse().unwrap();
        fields.as_object_mut().unwrap().remove("assignee");
        fields.as_object_mut().unwrap().remove("reporter");
        fields["project"] = json!({ "id": project.to_string(), "key": "DEMO", "name": "Demo" });
        fields["issuetype"]["name"] = "Bug".into();
        // Fettle sends only the ID, Jira answers with the rest.
        if let Some(priority) = fields.get_mut("priority") {
            priority["name"] = "High".into();
        }
        for version in fields["fixVersions"].as_array_mut().into_iter().flatten() {
            version["name"] = "Winter".into();
        }
        self.marks.push((id, body["properties"].clone()));
        self.created.push(body);
        self.issues.push(FakeIssue {
            assignee,
            project,
            fields,
            ..mine(id)
        });
        if self.breaks_after_change {
            self.breaks_at = Some(id);
        }
        if self.loses_responses {
            return ResponseTemplate::new(504);
        }
        ResponseTemplate::new(201)
            .set_body_json(json!({ "id": id.to_string(), "key": format!("DEMO-{id}") }))
    }

    /// The latest issues of the user, with their marks. The user has created all of them.
    pub(super) fn search_created(&self, jql: &str) -> Value {
        let project: u64 = jql
            .strip_prefix("project = ")
            .and_then(|rest| rest.split_once(" AND creator = currentUser()"))
            .and_then(|(id, _)| id.parse().ok())
            .unwrap_or_else(|| panic!("unexpected creation search: {jql}"));
        if self.outdated.is_some() {
            return json!({ "issues": [], "isLast": true });
        }
        let issues: Vec<_> = self
            .issues
            .iter()
            .filter(|issue| issue.project == project)
            .map(|issue| {
                let mark = self.marks.iter().find(|(id, _)| *id == issue.id);
                match mark {
                    Some((_, properties)) => {
                        let property = &properties[0];
                        let key = property["key"].as_str().unwrap();
                        json!({ "id": issue.id.to_string(),
                            "properties": { key: property["value"] } })
                    }
                    None => json!({ "id": issue.id.to_string() }),
                }
            })
            .collect();
        json!({ "issues": issues, "isLast": true })
    }
}

fn with_default(mut field: Value, value: Value) -> Value {
    field["hasDefaultValue"] = true.into();
    field["defaultValue"] = value;
    field
}

fn custom(id: &str, kind: &str, required: bool) -> Value {
    let kind = format!("com.atlassian.jira.plugin.system.customfieldtypes:{kind}");
    let options = json!([{ "id": "1", "value": "Option 1" }]);
    let others = json!({
        "schema": { "type": "any", "custom": kind },
        "operations": ["set"],
        "allowedValues": options,
    });
    field(id, required, others)
}

fn field(id: &str, required: bool, others: Value) -> Value {
    let mut field = json!({ "fieldId": id, "key": id, "name": format!("Name of {id}"),
        "required": required, "hasDefaultValue": false });
    let others = others.as_object().unwrap().clone();
    field.as_object_mut().unwrap().extend(others);
    field
}
