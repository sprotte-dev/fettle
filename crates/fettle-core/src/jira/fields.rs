//! Reads fields that Fettle only knows by their type. Whatever a field contains, this never fails:
//! an app can put anything into its fields, and the issue has to open anyway.

use std::{
    borrow::Cow,
    collections::{BTreeMap, HashMap, HashSet},
    slice,
};

use futures_util::future::try_join_all;
use jiff::Timestamp;
use serde::Deserialize;
use serde_json::{Map, Value, json};

use super::{
    JiraClient, JiraError, REQUESTS_AT_ONCE, board::SprintEntry, raw::RawUser, unless_refused,
};
use crate::{
    fields::{
        Choice, Field, FieldOption, FieldType, FieldValue, FilledField, Form, FormField, NO_TIME,
        Options, REPORTER, own_kind, sort,
    },
    issue::Person,
};

const JIRA: &str = "com.atlassian.jira.plugin.system.customfieldtypes:";
pub(super) const SPRINT: &str = "com.pyxis.greenhopper.jira:gh-sprint";
pub(super) const CHECKBOXES: &str =
    "com.atlassian.jira.plugin.system.customfieldtypes:multicheckboxes";
pub(super) const FLAG: &str = "com.atlassian.jira.plugin.system.customfieldtypes:flagged";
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

/// What Jira tells about a field of a form.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct FieldMeta {
    #[serde(default)]
    pub(super) required: bool,
    #[serde(default)]
    pub(super) name: String,
    #[serde(default)]
    schema: Schema,
    #[serde(default)]
    operations: Vec<String>,
    #[serde(default)]
    pub(super) allowed_values: Vec<Value>,
}

impl FieldMeta {
    /// Adds what the user can choose to the `options`, if Jira lists it. `None` for fields that
    /// Fettle leaves out. One that Jira does not let Fettle change is of the type `Other`.
    /// `several` are the operations for fields with several entries.
    pub(super) fn read(
        self,
        id: String,
        several: &[&str],
        options: &mut Options,
    ) -> Option<FormField> {
        let kind = self.schema.kind()?;
        Some(self.read_as(kind, id, several, options))
    }

    /// Like `read`, for a field that must not be left out. That includes fields that have their own
    /// place everywhere else.
    pub(super) fn read_required(self, id: String, options: &mut Options) -> FormField {
        let kind = own_kind(&id).or_else(|| self.schema.kind());
        self.read_as(kind.unwrap_or(FieldType::Other), id, &["set"], options)
    }

    /// Like `read_required`, for a field that can stay empty. `None` for one that Fettle cannot fill
    /// in. Jira fills in the default value of a field that it requires.
    pub(super) fn read_optional(self, id: String, options: &mut Options) -> Option<FormField> {
        let kind = own_kind(&id).or_else(|| self.schema.kind())?;
        let field = self.read_as(kind, id, &["set"], options);
        (field.field.kind != FieldType::Other).then_some(FormField {
            is_required: false,
            ..field
        })
    }

    /// What Jira fills in by default, if Fettle can show and send it like a value from the user.
    pub(super) fn read_default(&self, id: &str, value: Value) -> Option<FieldValue> {
        let kind = own_kind(id).or_else(|| self.schema.kind())?;
        let value = self.schema.read(value)?;
        // Jira would refuse an option that nobody should choose any more.
        let offered: Vec<_> = self.allowed_values.iter().filter_map(option).collect();
        let is_offered = |entry: &Choice| {
            let mut all = offered
                .iter()
                .flat_map(|option| option.below.iter().chain([&option.choice]));
            self.allowed_values.is_empty() || all.any(|offered| offered.id == entry.id)
        };
        (kind.fits(&value) && value.entries().iter().all(is_offered)).then_some(value)
    }

    fn read_as(
        self,
        kind: FieldType,
        id: String,
        several: &[&str],
        options: &mut Options,
    ) -> FormField {
        let mut field = Field {
            id,
            name: self.name,
            kind,
        };
        let can = |operation: &&str| self.operations.iter().any(|known| known == operation);
        let needed = if field.kind.has_several() {
            several
        } else {
            &["set"]
        };
        if !needed.iter().all(can) {
            field.kind = FieldType::Other;
        }
        let allowed: Vec<_> = self.allowed_values.iter().filter_map(option).collect();
        let has_retired_options = allowed.len() < self.allowed_values.len();
        if field.kind != FieldType::Other && !self.allowed_values.is_empty() {
            options.insert(field.id.clone(), allowed);
        }
        FormField {
            field,
            is_required: self.required,
            has_retired_options,
        }
    }
}

pub(super) fn sort_form(fields: &mut [FormField]) {
    fields.sort_by_cached_key(|FormField { field, .. }| {
        (field.name.to_lowercase(), field.id.clone())
    });
}

impl EditMeta {
    pub(super) fn read(self) -> Form {
        let can_edit = !self.fields.is_empty();
        let mut options = BTreeMap::new();
        let fields = self
            .fields
            .into_iter()
            .filter_map(|(id, meta)| meta.read(id, &["add", "remove"], &mut options));
        let mut fields: Vec<_> = fields.collect();
        sort_form(&mut fields);
        Form {
            fields,
            can_edit,
            is_general: false,
            options: Some(options),
        }
    }
}

/// `None` for one that nobody should choose any more.
fn option(value: &Value) -> Option<FieldOption> {
    if value["archived"] == true || value["disabled"] == true {
        return None;
    }
    let below = value["children"].as_array().into_iter().flatten();
    Some(FieldOption {
        choice: choice(value)?,
        below: below
            .filter_map(option)
            .map(|option| option.choice)
            .collect(),
        is_released: value["released"].as_bool(),
    })
}

/// How Jira expects the value of a field.
pub(super) fn write(kind: FieldType, value: Option<&FieldValue>) -> Value {
    if kind == FieldType::TimeTracking {
        return write_times(value);
    }
    match value {
        None | Some(FieldValue::Unreadable) => Value::Null,
        Some(FieldValue::Text(text) | FieldValue::Url(text)) => json!(text),
        Some(FieldValue::LongText(document)) => document.clone(),
        Some(FieldValue::Number(number)) => json!(number),
        Some(FieldValue::Date(date)) => json!(date),
        Some(FieldValue::Time(time)) => json!(time),
        Some(value) => match (kind, &value.entries()[..]) {
            (_, []) => Value::Null,
            (_, entries) if kind.has_several() => entries
                .iter()
                .map(|entry| write_entry(kind, entry))
                .collect(),
            (FieldType::Cascade, [above, below, ..]) => {
                json!({ "id": above.id, "child": { "id": below.id } })
            }
            (_, [entry, ..]) => write_entry(kind, entry),
        },
    }
}

/// Jira sends and expects some IDs as numbers. It refuses anything else on its own.
pub(super) fn number(id: &str) -> Value {
    id.parse::<u64>().map_or_else(|_| json!(id), Value::from)
}

pub(super) fn write_entry(kind: FieldType, entry: &Choice) -> Value {
    let id = &entry.id;
    match kind {
        FieldType::Person | FieldType::People => json!({ "accountId": id }),
        FieldType::Group | FieldType::Groups => json!({ "groupId": id }),
        FieldType::Labels | FieldType::Team => json!(id),
        FieldType::Sprint => number(id),
        _ => json!({ "id": id }),
    }
}

/// Jira ignores everything that would leave an estimate empty.
fn write_times(value: Option<&FieldValue>) -> Value {
    let Some(FieldValue::TimeTracking {
        estimate,
        remaining,
        ..
    }) = value
    else {
        return json!({ "originalEstimate": NO_TIME, "remainingEstimate": NO_TIME });
    };
    let times = [
        ("originalEstimate", estimate),
        ("remainingEstimate", remaining),
    ];
    let times = times.into_iter().filter_map(|(name, time)| {
        let time = time.as_ref()?;
        Some((name.to_owned(), json!(time)))
    });
    Value::Object(times.collect())
}

/// The most boards whose sprints are worth the wait.
const MOST_BOARDS: usize = 20;

/// How the ID of a field that a team has added begins.
pub(crate) const CUSTOM_FIELD: &str = "customfield_";

/// How a search calls the field.
pub(crate) fn name_in_search(field_id: &str) -> Cow<'_, str> {
    match field_id.strip_prefix(CUSTOM_FIELD) {
        Some(number) => format!("cf[{number}]").into(),
        None => field_id.into(),
    }
}

impl JiraClient {
    /// What the user can choose for a field whose form does not list it. `None` for all others.
    pub(crate) async fn find_options(
        &self,
        project_id: &str,
        field: &Field,
        query: &str,
    ) -> Result<Option<Vec<FieldOption>>, JiraError> {
        let found = match field.kind {
            FieldType::Labels | FieldType::Team => self.suggestions(&field.id, query).await?,
            FieldType::Group | FieldType::Groups => self.groups(query).await?,
            FieldType::Sprint => self.open_sprints(project_id).await?,
            _ => return Ok(None),
        };
        Ok(Some(found.into_iter().map(FieldOption::from).collect()))
    }

    /// What Jira itself suggests while someone writes a search.
    async fn suggestions(&self, field_id: &str, query: &str) -> Result<Vec<Choice>, JiraError> {
        let request = self
            .get("/rest/api/3/jql/autocompletedata/suggestions")
            .query(&[
                ("fieldName", &*name_in_search(field_id)),
                ("fieldValue", query),
            ]);
        let found: RawSuggestions = self.send(request).await?;
        let suggestion = |raw: RawSuggestion| Choice {
            name: without_markup(&raw.display_name),
            id: raw.value,
        };
        Ok(found.results.into_iter().map(suggestion).collect())
    }

    async fn groups(&self, query: &str) -> Result<Vec<Choice>, JiraError> {
        let request = self
            .get("/rest/api/3/groups/picker")
            .query(&[("query", query), ("maxResults", "100")]);
        let found: RawGroups = self.send(request).await?;
        Ok(found.groups.iter().filter_map(choice).collect())
    }

    /// Those of all boards of the project. An issue can also be in a sprint of another project, but
    /// nobody looks for that here.
    async fn open_sprints(&self, project_id: &str) -> Result<Vec<Choice>, JiraError> {
        let mut boards = self.scrum_boards(project_id).await?;
        boards.truncate(MOST_BOARDS);
        let mut found = Vec::new();
        for boards in boards.chunks(REQUESTS_AT_ONCE) {
            let requests = boards.iter().map(async |board| {
                // Some boards only turn out to have no sprints when asked for them.
                unless_refused(self.sprints_of(board, "active,future").await)
            });
            found.extend(try_join_all(requests).await?);
        }
        let mut known = HashSet::new();
        let sprints = found.into_iter().flatten().flatten();
        Ok(sprints
            .filter(|sprint| known.insert(sprint.id.clone()))
            .map(|SprintEntry { id, name }| Choice { id, name })
            .collect())
    }
}

#[derive(Deserialize)]
struct RawSuggestions {
    results: Vec<RawSuggestion>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct RawSuggestion {
    value: String,
    display_name: String,
}

#[derive(Deserialize)]
struct RawGroups {
    groups: Vec<Value>,
}

/// Jira marks what was typed in bold.
fn without_markup(name: &str) -> String {
    [
        ("<b>", ""),
        ("</b>", ""),
        ("&lt;", "<"),
        ("&gt;", ">"),
        ("&quot;", "\""),
        ("&#39;", "'"),
        ("&amp;", "&"),
    ]
    .iter()
    .fold(name.to_owned(), |name, (from, to)| name.replace(from, to))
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

    pub(super) fn kind(&self) -> Option<FieldType> {
        let Some(custom) = &self.custom else {
            // All other fields that Jira has built in have an edit of their own, or say nothing.
            return Some(match self.system.as_deref()? {
                "components" => FieldType::Components,
                "fixVersions" | "versions" => FieldType::Versions,
                "environment" => FieldType::LongText,
                "timetracking" => FieldType::TimeTracking,
                "security" => FieldType::Choice,
                REPORTER => FieldType::Person,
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
    let time = |name: &str| {
        let time = value[name].as_str().filter(|time| *time != NO_TIME);
        time.map(str::to_owned)
    };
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
    fn reads_only_default_values_that_the_user_could_have_entered() {
        let default = |kind: &str, custom: &str, allowed: Value, value: Value| {
            let meta: FieldMeta = serde_json::from_value(json!({
                "schema": { "type": kind, "custom": format!("{JIRA}{custom}") },
                "allowedValues": allowed,
            }))
            .unwrap();
            meta.read_default("customfield_1", value)
        };
        let none = || json!([]);
        assert_eq!(
            default("date", "datepicker", none(), json!("2027-01-31")),
            Some(FieldValue::Date("2027-01-31".parse().unwrap()))
        );
        let document = json!({ "type": "doc", "version": 1, "content": [
            { "type": "paragraph", "content": [{ "type": "text", "text": "Boil it" }] },
        ] });
        assert_eq!(
            default("string", "textarea", none(), document.clone()),
            Some(FieldValue::LongText(document))
        );
        // Jira would refuse a long text without its format.
        assert_eq!(
            default("string", "textarea", none(), json!("Boil it")),
            None
        );
        assert_eq!(default("number", "float", none(), json!("many")), None);

        let teas = json!([
            { "id": "1", "value": "Green", "children": [{ "id": "2", "value": "Sencha" }] },
            { "id": "3", "value": "Black", "disabled": true },
        ]);
        let sencha =
            json!({ "id": "1", "value": "Green", "child": { "id": "2", "value": "Sencha" } });
        assert_eq!(
            default("option-with-child", "cascadingselect", teas.clone(), sencha),
            Some(choices(&[("1", "Green"), ("2", "Sencha")]))
        );
        let black = json!([{ "id": "3", "value": "Black" }]);
        assert_eq!(default("array", "multiselect", teas, black), None);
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
    fn writes_every_type_like_jira_expects_it() {
        let one = |id: &str| Some(choices(&[(id, "Tea")]));
        let time = "2027-01-31T09:00:00Z".parse().unwrap();
        let times = |estimate: Option<&str>, remaining: Option<&str>| {
            Some(FieldValue::TimeTracking {
                estimate: estimate.map(str::to_owned),
                remaining: remaining.map(str::to_owned),
                spent: Some("4h".into()),
            })
        };
        for (kind, value, expected) in [
            (FieldType::Text, None, json!(null)),
            (
                FieldType::DateTime,
                Some(FieldValue::Time(time)),
                json!("2027-01-31T09:00:00Z"),
            ),
            (
                FieldType::Person,
                Some(FieldValue::People(vec![sam()])),
                json!({ "accountId": "sam" }),
            ),
            (FieldType::Choice, one("7"), json!({ "id": "7" })),
            (FieldType::Cascade, one("7"), json!({ "id": "7" })),
            (
                FieldType::Cascade,
                Some(choices(&[("7", "Tea"), ("8", "Green")])),
                json!({ "id": "7", "child": { "id": "8" } }),
            ),
            (FieldType::Group, one("g1"), json!({ "groupId": "g1" })),
            (FieldType::Team, one("t1"), json!("t1")),
            (FieldType::Sprint, one("12"), json!(12)),
            (
                FieldType::TimeTracking,
                times(Some("2d"), None),
                json!({ "originalEstimate": "2d" }),
            ),
            (
                FieldType::TimeTracking,
                None,
                json!({ "originalEstimate": "0m", "remainingEstimate": "0m" }),
            ),
        ] {
            assert_eq!(write(kind, value.as_ref()), expected, "{kind:?} {value:?}");
        }
    }

    #[test]
    fn a_form_only_offers_what_works() {
        let kind = |name: &str| json!({ "type": "any", "custom": format!("{JIRA}{name}") });
        let meta: EditMeta = serde_json::from_value(json!({ "fields": {
            "customfield_1": {
                "name": "Rooms", "schema": kind("multiselect"), "operations": ["set", "add", "remove"],
                "allowedValues": [{ "id": "1", "value": "Kitchen" }, { "id": "2", "value": "Attic", "disabled": true }],
            },
            "customfield_2": { "name": "Tags", "schema": kind("labels"), "operations": ["set"] },
            "customfield_3": {
                "name": "Kind of tea", "schema": kind("cascadingselect"), "operations": ["set"], "required": true,
                "allowedValues": [{ "id": "1", "value": "Green", "children": [{ "id": "2", "value": "Sencha" }] }],
            },
            "fixVersions": {
                "name": "Versions", "schema": { "type": "array", "system": "fixVersions" }, "operations": ["set", "add", "remove"],
                "allowedValues": [
                    { "id": "1", "name": "Autumn", "archived": false, "released": true },
                    { "id": "2", "name": "Winter", "archived": false, "released": false },
                ],
            },
        } }))
        .unwrap();
        let form = meta.read();
        let kinds: Vec<_> = form
            .fields
            .iter()
            .map(|field| (&*field.field.name, field.field.kind))
            .collect();
        assert_eq!(
            kinds,
            [
                ("Kind of tea", FieldType::Cascade),
                ("Rooms", FieldType::Choices),
                ("Tags", FieldType::Other),
                ("Versions", FieldType::Versions),
            ]
        );
        assert!(form.fields[0].is_required);
        let retired: Vec<_> = form.fields.iter().map(|f| f.has_retired_options).collect();
        assert_eq!(retired, [false, true, false, false]);
        let options = form.options.unwrap();
        assert_eq!(options["customfield_1"].len(), 1);
        assert_eq!(options["customfield_3"][0].below[0].name, "Sencha");
        assert!(!options.contains_key("customfield_2"));
        assert_eq!(options["customfield_1"][0].is_released, None);
        let versions = options["fixVersions"].iter();
        let released: Vec<_> = versions.map(|version| version.is_released).collect();
        assert_eq!(released, [Some(true), Some(false)]);
    }

    #[test]
    fn suggestions_lose_the_marks_of_the_search() {
        assert_eq!(
            without_markup("<b>Tea</b> &amp; &lt;milk&gt;"),
            "Tea & <milk>"
        );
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
