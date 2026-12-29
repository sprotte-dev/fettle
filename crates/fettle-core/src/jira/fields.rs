//! Reads fields that Fettle only knows by their type. Whatever a field contains, this never fails:
//! an app can put anything into its fields, and the issue has to open anyway.

use std::{collections::HashMap, slice};

use jiff::Timestamp;
use serde::Deserialize;
use serde_json::{Map, Value};

use super::raw::RawUser;
use crate::{
    fields::{Choice, Field, FieldType, FieldValue, FilledField, Form, FormField, sort},
    issue::Person,
};

const JIRA: &str = "com.atlassian.jira.plugin.system.customfieldtypes:";
pub(super) const SPRINT: &str = "com.pyxis.greenhopper.jira:gh-sprint";
const SLA: &str = "com.atlassian.servicedesk:sd-sla-field";
const REQUEST_TYPE: &str = "com.atlassian.servicedesk:vp-origin";
/// Counts the forms of an issue. Every issue of a service project has four of these fields.
const FORM_COUNT: &str = "com.atlassian.jira.plugins.proforma-managed-fields:forms-";
const YES_OR_NO: &str = "jira.polaris:boolean";

/// Fields that are only there for Jira itself, or whose content Fettle shows elsewhere.
const HIDDEN: [&str; 11] = [
    "com.pyxis.greenhopper.jira:gh-lexo-rank",
    "com.pyxis.greenhopper.jira:gh-epic-color",
    "com.pyxis.greenhopper.jira:gh-epic-status",
    "com.pyxis.greenhopper.jira:jsw-issue-color",
    // Both have become the parent.
    "com.pyxis.greenhopper.jira:gh-epic-link",
    "com.atlassian.jpo:jpo-custom-field-parent",
    "com.atlassian.jira.ext.charting:timeinstatus",
    "com.atlassian.jira.ext.charting:firstresponsedate",
    "com.atlassian.jira.plugins.jira-development-integration-plugin:devsummarycf",
    "com.atlassian.jira.plugins.jira-development-integration-plugin:vulnerabilitycf",
    "com.atlassian.jira.plugins.jira-development-integration-plugin:designcf",
];

/// How Jira describes fields next to the issues it sends.
#[derive(Default, Deserialize)]
pub(super) struct FieldNames {
    #[serde(default)]
    names: HashMap<String, String>,
    #[serde(default)]
    schema: HashMap<String, Schema>,
}

impl FieldNames {
    /// Everything that is not empty.
    pub(super) fn read(&self, values: Map<String, Value>) -> Vec<FilledField> {
        let filled = values.into_iter().filter_map(|(id, value)| {
            let schema = self.schema.get(&id)?;
            Some(FilledField {
                value: schema.read(value)?,
                field: schema.field(id.clone(), self.names.get(&id)?)?,
            })
        });
        let mut filled: Vec<_> = filled.collect();
        sort(&mut filled);
        filled
    }
}

/// What the user can change in an issue.
#[derive(Deserialize)]
pub(super) struct EditMeta {
    #[serde(default)]
    fields: HashMap<String, FieldMeta>,
}

#[derive(Deserialize)]
struct FieldMeta {
    #[serde(default)]
    required: bool,
    #[serde(default)]
    name: String,
    #[serde(default)]
    schema: Schema,
}

impl EditMeta {
    pub(super) fn read(self) -> Form {
        let can_edit = !self.fields.is_empty();
        let fields = self.fields.into_iter().filter_map(|(id, meta)| {
            Some(FormField {
                field: meta.schema.field(id, &meta.name)?,
                is_required: meta.required,
            })
        });
        let mut fields: Vec<_> = fields.collect();
        fields.sort_by_cached_key(|FormField { field, .. }| {
            (field.name.to_lowercase(), field.id.clone())
        });
        Form { fields, can_edit }
    }
}

#[derive(Default, Deserialize)]
pub(super) struct Schema {
    #[serde(default)]
    r#type: String,
    pub(super) custom: Option<String>,
    system: Option<String>,
}

impl Schema {
    /// `None` for fields that Fettle leaves out.
    fn field(&self, id: String, name: &str) -> Option<Field> {
        Some(Field {
            kind: self.kind()?,
            id,
            name: name.to_owned(),
        })
    }

    fn kind(&self) -> Option<FieldType> {
        let Some(custom) = &self.custom else {
            // All other fields that Jira has built in have their own place, or say nothing.
            return Some(match self.system.as_deref()? {
                "components" => FieldType::Components,
                "fixVersions" | "versions" => FieldType::Versions,
                "environment" => FieldType::LongText,
                "timetracking" => FieldType::TimeTracking,
                "security" => FieldType::Choice,
                "resolution" | "resolutiondate" => FieldType::Other,
                _ => return None,
            });
        };
        if HIDDEN.contains(&custom.as_str()) {
            return None;
        }
        let Some(name) = custom.strip_prefix(JIRA) else {
            return Some(match custom.as_str() {
                SPRINT => FieldType::Sprint,
                "com.pyxis.greenhopper.jira:jsw-story-points" => FieldType::Number,
                "com.pyxis.greenhopper.jira:gh-epic-label" => FieldType::Text,
                "com.atlassian.jpo:jpo-custom-field-baseline-start"
                | "com.atlassian.jpo:jpo-custom-field-baseline-end" => FieldType::Date,
                "com.atlassian.servicedesk:sd-request-participants" => FieldType::People,
                _ => FieldType::Other,
            });
        };
        Some(match name {
            "textfield" => FieldType::Text,
            "textarea" => FieldType::LongText,
            "float" | "storypoint" => FieldType::Number,
            "datepicker" => FieldType::Date,
            "datetime" => FieldType::DateTime,
            "url" => FieldType::Url,
            "userpicker" => FieldType::Person,
            // A team can allow only one person, which the type of the value tells.
            "people" if self.r#type == "user" => FieldType::Person,
            "people" | "multiuserpicker" => FieldType::People,
            "select" | "radiobuttons" | "jwm-category" => FieldType::Choice,
            "multiselect" | "multicheckboxes" => FieldType::Choices,
            "cascadingselect" => FieldType::Cascade,
            "labels" => FieldType::Labels,
            "grouppicker" => FieldType::Group,
            "multigrouppicker" => FieldType::Groups,
            "version" => FieldType::Version,
            "multiversion" => FieldType::Versions,
            "project" => FieldType::Project,
            "atlassian-team" => FieldType::Team,
            _ => FieldType::Other,
        })
    }

    /// `None` when the field is empty.
    fn read(&self, value: Value) -> Option<FieldValue> {
        if is_empty(&value) {
            return None;
        }
        let text = value.as_str();
        match self.custom.as_deref() {
            Some(SPRINT) => return Some(sprints(&value)),
            Some(SLA) => return time_goal(&value),
            Some(REQUEST_TYPE) => return readable(&value["requestType"]),
            Some(YES_OR_NO) => {
                return Some(yes_or_no(
                    value.as_f64().is_some_and(|number| number != 0.0),
                ));
            }
            Some(custom) if custom.starts_with(FORM_COUNT) && value.as_f64() == Some(0.0) => {
                return None;
            }
            _ => {}
        }
        let known = match self.r#type.as_str() {
            "date" => text.and_then(|day| day.parse().ok()).map(FieldValue::Date),
            "datetime" => text
                .and_then(|time| time.parse().ok())
                .map(FieldValue::Time),
            "timetracking" => return time_tracking(&value),
            "option-with-child" => {
                let levels = [choice(&value), choice(&value["child"])];
                Some(FieldValue::Choices(levels.into_iter().flatten().collect()))
            }
            _ => match (self.kind(), text) {
                (Some(FieldType::Url), Some(url)) => Some(FieldValue::Url(url.to_owned())),
                // Anything that someone has typed is fine.
                (Some(FieldType::Text | FieldType::LongText), Some(text)) => {
                    Some(FieldValue::Text(text.to_owned()))
                }
                _ => None,
            },
        };
        known.or_else(|| readable(&value))
    }
}

fn is_empty(value: &Value) -> bool {
    match value {
        Value::Null => true,
        Value::String(text) => text.trim().is_empty(),
        Value::Array(items) => items.iter().all(is_empty),
        Value::Object(_) if value["type"] == "doc" => is_blank(value),
        Value::Object(object) => object.is_empty(),
        Value::Bool(_) | Value::Number(_) => false,
    }
}

/// Clearing a text in Jira can leave an empty paragraph behind.
fn is_blank(document: &Value) -> bool {
    let blocks = match document.get("content") {
        None => return true,
        Some(content) => content.as_array(),
    };
    let is_empty = |block: &Value| {
        let content = block.get("content");
        content.is_none_or(|content| content.as_array().is_some_and(Vec::is_empty))
    };
    blocks.is_some_and(|blocks| {
        blocks
            .iter()
            .all(|block| block["type"] == "paragraph" && is_empty(block))
    })
}

/// Whether the window can show it. An app can put anything into its fields, and a part without a
/// type would keep the whole issue from opening.
fn is_document(node: &Value) -> bool {
    let all = |name: &str, is_valid: fn(&Value) -> bool| match node.get(name) {
        None => true,
        Some(Value::Array(items)) => items.iter().all(is_valid),
        Some(_) => false,
    };
    node["type"].is_string()
        && node.get("text").is_none_or(Value::is_string)
        && all("marks", |mark| mark["type"].is_string())
        && all("content", is_document)
}

/// Makes the best of a value whose type Fettle does not know.
fn readable(value: &Value) -> Option<FieldValue> {
    if is_empty(value) {
        return None;
    }
    Some(match value {
        Value::String(text) => plain(text).map_or(FieldValue::Unreadable, FieldValue::Text),
        Value::Number(number) => FieldValue::Number(number.clone()),
        Value::Bool(is_yes) => yes_or_no(*is_yes),
        Value::Object(_) if value["type"] == "doc" => {
            if is_document(value) {
                FieldValue::LongText(value.clone())
            } else {
                FieldValue::Unreadable
            }
        }
        Value::Object(_) => several(slice::from_ref(value)),
        Value::Array(items) => several(items),
        Value::Null => return None,
    })
}

fn yes_or_no(is_yes: bool) -> FieldValue {
    FieldValue::Text(if is_yes { "Yes" } else { "No" }.into())
}

/// Leaving out one of several values would look as if all of them were there.
fn several(values: &[Value]) -> FieldValue {
    let people: Option<Vec<_>> = values.iter().map(person).collect();
    if let Some(people) = people {
        return FieldValue::People(people);
    }
    let choices: Option<Vec<_>> = values.iter().map(choice).collect();
    choices.map_or(FieldValue::Unreadable, FieldValue::Choices)
}

fn person(value: &Value) -> Option<Person> {
    value.get("accountId")?;
    let user = RawUser::deserialize(value).ok()?;
    Some(user.into())
}

fn choice(value: &Value) -> Option<Choice> {
    // A label is its own ID.
    if let Some(name) = value.as_str() {
        let name = plain(name)?;
        return Some(Choice {
            id: name.clone(),
            name,
        });
    }
    let name = ["value", "displayName", "name", "title", "key"]
        .iter()
        .find_map(|key| value[key].as_str().filter(|name| !name.is_empty()))?;
    let id = match (&value["id"], &value["groupId"]) {
        (Value::Number(id), _) => id.to_string(),
        (Value::String(id), _) | (_, Value::String(id)) => id.clone(),
        _ => name.to_owned(),
    };
    Some(Choice {
        id,
        name: name.to_owned(),
    })
}

/// `None` for a text that only programs understand.
fn plain(text: &str) -> Option<String> {
    let text = text.trim();
    if text.starts_with('{')
        && let Ok(range) = serde_json::from_str::<Range>(text)
    {
        return Some(match range {
            Range { start, end } if start == end => start,
            Range { start, end } => format!("{start} to {end}"),
        });
    }
    let is_technical = text.starts_with(['{', '[']) || text.starts_with("ari:");
    (!is_technical).then(|| text.to_owned())
}

/// How Jira Product Discovery saves a period.
#[derive(Deserialize)]
struct Range {
    start: String,
    end: String,
}

/// Those that are not over yet. Jira also names all earlier ones, of which the last one is enough.
fn sprints(value: &Value) -> FieldValue {
    let all = value.as_array().map_or(&[][..], Vec::as_slice);
    let is_open = |sprint: &&Value| sprint["state"] != "closed";
    let mut shown: Vec<Value> = all.iter().filter(is_open).cloned().collect();
    if shown.is_empty() {
        let last = all
            .iter()
            .max_by_key(|sprint| sprint["completeDate"].as_str().unwrap_or_default());
        shown.extend(last.cloned());
    }
    several(&shown)
}

/// Until when a service team wants to have something done, or whether it was in time. How much time
/// is left would be outdated right away.
fn time_goal(value: &Value) -> Option<FieldValue> {
    let running = &value["ongoingCycle"];
    if running.is_object() {
        let end = running["breachTime"]["epochMillis"].as_i64();
        let end = end.and_then(|end| Timestamp::from_millisecond(end).ok());
        return Some(match end {
            _ if running["paused"] == true => FieldValue::Text("Paused".into()),
            Some(end) => FieldValue::Time(end),
            None => FieldValue::Text("Running".into()),
        });
    }
    let last = value["completedCycles"].as_array()?.last()?;
    let is_late = last["breached"].as_bool()?;
    let text = if is_late { "Missed" } else { "In time" };
    Some(FieldValue::Text(text.into()))
}

fn time_tracking(value: &Value) -> Option<FieldValue> {
    let time = |name: &str| value[name].as_str().map(str::to_owned);
    let (estimate, remaining, spent) = (
        time("originalEstimate"),
        time("remainingEstimate"),
        time("timeSpent"),
    );
    (estimate.is_some() || remaining.is_some() || spent.is_some()).then_some(
        FieldValue::TimeTracking {
            estimate,
            remaining,
            spent,
        },
    )
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

    fn schema(kind: &str, custom: &str) -> Schema {
        Schema {
            r#type: kind.into(),
            custom: Some(custom.into()),
            system: None,
        }
    }

    /// A field with one of the types that Jira brings along.
    fn read(kind: &str, custom: &str, value: Value) -> Option<(FieldType, FieldValue)> {
        let schema = schema(kind, &format!("{JIRA}{custom}"));
        Some((schema.kind()?, schema.read(value)?))
    }

    fn choices(names: &[(&str, &str)]) -> FieldValue {
        let choices = names.iter().map(|&(id, name)| Choice {
            id: id.into(),
            name: name.into(),
        });
        FieldValue::Choices(choices.collect())
    }

    fn sam() -> Person {
        Person {
            id: "sam".into(),
            name: "Sam Potter".into(),
            picture: None,
        }
    }

    #[test]
    fn reads_every_type_that_jira_brings_along() {
        let text = |text: &str| FieldValue::Text(text.into());
        let person = json!({ "accountId": "sam", "displayName": "Sam Potter" });
        let document = json!({ "type": "doc", "version": 1, "content": [
            { "type": "paragraph", "content": [{ "type": "text", "text": "Boil it" }] },
        ] });
        let option = json!({ "id": "7", "value": "Annoying" });
        let named = json!([{ "id": "7", "name": "Winter" }]);
        let cases = [
            (
                ("string", "textfield"),
                json!("{T-7}"),
                (FieldType::Text, text("{T-7}")),
            ),
            (
                ("string", "textarea"),
                document.clone(),
                (FieldType::LongText, FieldValue::LongText(document)),
            ),
            (
                ("number", "float"),
                json!(2.5),
                (
                    FieldType::Number,
                    FieldValue::Number(serde_json::Number::from_f64(2.5).unwrap()),
                ),
            ),
            (
                ("date", "datepicker"),
                json!("2027-01-31"),
                (
                    FieldType::Date,
                    FieldValue::Date("2027-01-31".parse().unwrap()),
                ),
            ),
            (
                ("datetime", "datetime"),
                json!("2027-01-31T10:00:00.000+0100"),
                (
                    FieldType::DateTime,
                    FieldValue::Time("2027-01-31T09:00:00Z".parse().unwrap()),
                ),
            ),
            (
                ("string", "url"),
                json!("https://example.com"),
                (
                    FieldType::Url,
                    FieldValue::Url("https://example.com".into()),
                ),
            ),
            (
                ("user", "userpicker"),
                person.clone(),
                (FieldType::Person, FieldValue::People(vec![sam()])),
            ),
            (
                ("array", "multiuserpicker"),
                json!([person, person]),
                (FieldType::People, FieldValue::People(vec![sam(), sam()])),
            ),
            (
                ("array", "people"),
                json!([person]),
                (FieldType::People, FieldValue::People(vec![sam()])),
            ),
            (
                ("option", "radiobuttons"),
                option.clone(),
                (FieldType::Choice, choices(&[("7", "Annoying")])),
            ),
            (
                ("array", "multicheckboxes"),
                json!([option]),
                (FieldType::Choices, choices(&[("7", "Annoying")])),
            ),
            (
                ("option-with-child", "cascadingselect"),
                json!({ "id": "1", "value": "Tea", "child": { "id": "2", "value": "Green" } }),
                (FieldType::Cascade, choices(&[("1", "Tea"), ("2", "Green")])),
            ),
            (
                ("option-with-child", "cascadingselect"),
                json!({ "id": "1", "value": "Tea" }),
                (FieldType::Cascade, choices(&[("1", "Tea")])),
            ),
            (
                ("array", "labels"),
                json!(["loose"]),
                (FieldType::Labels, choices(&[("loose", "loose")])),
            ),
            (
                ("array", "multigrouppicker"),
                json!([{ "name": "Tasters", "groupId": "g1" }]),
                (FieldType::Groups, choices(&[("g1", "Tasters")])),
            ),
            (
                ("array", "multiversion"),
                named,
                (FieldType::Versions, choices(&[("7", "Winter")])),
            ),
            (
                ("team", "atlassian-team"),
                json!({ "id": "t1", "name": "Kitchen team" }),
                (FieldType::Team, choices(&[("t1", "Kitchen team")])),
            ),
        ];
        for ((kind, custom), value, expected) in cases {
            assert_eq!(read(kind, custom, value), Some(expected), "{custom}");
        }
    }

    #[test]
    fn an_empty_field_has_no_value() {
        let blank = json!({ "type": "doc", "version": 1, "content": [{ "type": "paragraph" }] });
        for value in [json!(null), json!(""), json!([]), json!({}), blank] {
            assert_eq!(read("string", "textarea", value), None);
        }
    }

    #[test]
    fn says_so_when_only_jira_can_show_a_value() {
        let read = |value: Value| schema("any", "com.example.app:field").read(value);
        for value in [
            json!({ "workspaceId": "1", "objectId": "2" }),
            json!("{\"internal\":true}"),
            json!("ari:cloud:townsquare::project/1"),
            json!("[\"Alex\",\"Sam\"]"),
            json!({ "type": "doc", "content": [null] }),
            json!({ "type": "doc", "content": "Tea" }),
            json!({ "type": "doc", "content": [{ "type": "paragraph", "content": "Tea" }] }),
            json!({ "type": "doc", "content": [{ "type": "text", "text": {} }] }),
            // Nobody would notice that the second one is missing.
            json!([{ "name": "Known" }, { "objectId": "2" }]),
        ] {
            assert_eq!(read(value.clone()), Some(FieldValue::Unreadable), "{value}");
        }
        let period = json!("{\"start\":\"2027-01-01\",\"end\":\"2027-01-31\"}");
        let text = |text: &str| Some(FieldValue::Text(text.into()));
        assert_eq!(read(period), text("2027-01-01 to 2027-01-31"));
        assert_eq!(read(json!(true)), text("Yes"));
        assert_eq!(read(json!("Blocked (2)")), text("Blocked (2)"));
    }

    #[test]
    fn shows_open_sprints_or_the_last_one() {
        let sprint = |id: u32, state: &str, end: Option<&str>| json!({ "id": id, "name": format!("Sprint {id}"), "state": state, "completeDate": end });
        let old = sprint(1, "closed", Some("2026-11-01T10:00:00.000Z"));
        let last = sprint(2, "closed", Some("2026-12-01T10:00:00.000Z"));
        let read = |value: Value| schema("array", SPRINT).read(value);

        let open = read(json!([old, sprint(3, "active", None), last]));
        assert_eq!(open, Some(choices(&[("3", "Sprint 3")])));
        assert_eq!(
            read(json!([last, old])),
            Some(choices(&[("2", "Sprint 2")]))
        );
    }

    #[test]
    fn tells_when_a_service_team_wants_to_be_done() {
        let read = |value: Value| schema("sd-servicelevelagreement", SLA).read(value);
        let running = json!({ "name": "Time to resolution", "completedCycles": [],
            "ongoingCycle": { "breachTime": { "epochMillis": 1_801_386_000_000_i64 } } });
        let time = Timestamp::from_millisecond(1_801_386_000_000).unwrap();
        assert_eq!(read(running.clone()), Some(FieldValue::Time(time)));
        let mut paused = running;
        paused["ongoingCycle"]["paused"] = true.into();
        assert_eq!(read(paused), Some(FieldValue::Text("Paused".into())));
        let done = json!({ "completedCycles": [{ "breached": true }, { "breached": false }] });
        assert_eq!(read(done), Some(FieldValue::Text("In time".into())));
        assert_eq!(read(json!({ "completedCycles": [] })), None);
    }

    #[test]
    fn leaves_out_what_is_only_there_for_jira() {
        let system = |name: &str| Schema {
            r#type: "any".into(),
            custom: None,
            system: Some(name.into()),
        };
        assert_eq!(system("votes").kind(), None);
        assert_eq!(system("summary").kind(), None);
        assert_eq!(system("fixVersions").kind(), Some(FieldType::Versions));
        assert_eq!(schema("any", HIDDEN[0]).kind(), None);
        let count = schema("number", &format!("{FORM_COUNT}open-field-cftype"));
        assert_eq!(count.read(json!(0.0)), None);
        assert!(count.read(json!(2.0)).is_some());
    }
}
