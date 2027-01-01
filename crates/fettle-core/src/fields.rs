//! The fields of an issue that have no place of their own in Fettle, such as those that a team has
//! added. Fettle knows the types of these fields, but never a single field.

use std::{collections::BTreeMap, mem};

use jiff::{Timestamp, civil::Date};
use serde::{Deserialize, Deserializer, Serialize};
use serde_json::{Number, Value};

use crate::issue::{IssueDetails, Parent, Person, Priority};

/// What is left of an estimate that someone has removed.
pub(crate) const NO_TIME: &str = "0m";

/// What Jira calls a field, and what it can contain.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Field {
    /// Differs between sites.
    pub id: String,
    /// In the user's language. Several fields can have the same one.
    pub name: String,
    #[serde(rename = "type")]
    pub kind: FieldType,
}

/// The ID that this field has on every site.
pub(crate) const DUE: &str = "duedate";

/// Has its own place in an issue as well, but changes like the fields that a team has added: Jira's
/// form says whether the user may do so.
pub(crate) const REPORTER: &str = "reporter";

/// The field that puts an issue into releases.
pub(crate) const FIX_VERSIONS: &str = "fixVersions";

impl Field {
    pub(crate) fn due(name: String) -> Self {
        Self {
            id: DUE.into(),
            name,
            kind: FieldType::Date,
        }
    }
}

/// The type of a field that every list loads anyway, because it has its own place in an issue.
pub(crate) fn kind_in_every_list(id: &str) -> Option<FieldType> {
    match id {
        REPORTER => Some(FieldType::Person),
        "parent" => Some(FieldType::Choice),
        DUE => Some(FieldType::Date),
        _ => None,
    }
}

/// A field of the site that lists can show, sort and filter by.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SiteField {
    #[serde(flatten)]
    pub field: Field,
    /// Only the issues of this project have it. `None` when it is not limited to one.
    pub project_id: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FieldChoice {
    #[serde(flatten)]
    pub field: SiteField,
    /// Whether the user wants to see it in lists.
    pub is_chosen: bool,
}

/// What the chosen fields contain, by their ID. A field that is empty is there without a value,
/// and one that is not loaded yet is missing.
pub type ListValues = BTreeMap<String, Option<FieldValue>>;

pub(crate) fn read_values<'de, D: Deserializer<'de>>(values: D) -> Result<ListValues, D::Error> {
    #[derive(Deserialize)]
    struct Saved(#[serde(deserialize_with = "read_value")] FieldValue);
    let values = BTreeMap::<String, Option<Saved>>::deserialize(values)?;
    let values = values.into_iter();
    Ok(values
        .map(|(id, value)| (id, value.map(|Saved(value)| value)))
        .collect())
}

/// The type of a field that a status change can ask for although it is not in `Content::fields`.
pub(crate) fn own_kind(field_id: &str) -> Option<FieldType> {
    match field_id {
        "assignee" => Some(FieldType::Person),
        "priority" => Some(FieldType::Choice),
        "labels" => Some(FieldType::Labels),
        "description" => Some(FieldType::LongText),
        DUE => Some(FieldType::Date),
        _ => None,
    }
}

impl IssueDetails {
    /// What is in a field, also in one that has its own place in an issue.
    pub(crate) fn value_of(&self, field_id: &str) -> Option<FieldValue> {
        let issue = &self.issue;
        let people = |person: &Option<Person>| Some(FieldValue::People(vec![person.clone()?]));
        match field_id {
            "assignee" => people(&issue.assignee),
            REPORTER => people(&issue.fields.reporter),
            "priority" => {
                let Priority { id, name } = issue.priority.clone()?;
                Some(FieldValue::Choices(vec![Choice { id, name }]))
            }
            "parent" => {
                let Parent { id, key, .. } = issue.fields.parent.clone()?;
                Some(FieldValue::Choices(vec![Choice { id, name: key }]))
            }
            "labels" => {
                let labels = issue.fields.labels.iter().map(|label| Choice {
                    id: label.clone(),
                    name: label.clone(),
                });
                FieldValue::from_entries(FieldType::Labels, labels.collect())
            }
            "description" => self.description.clone().map(FieldValue::LongText),
            DUE => issue.fields.due.map(FieldValue::Date),
            _ => self.other_value(field_id).cloned(),
        }
    }

    /// Whether the description and all fields without a place of their own are from this version.
    pub(crate) fn is_current(&self) -> bool {
        self.details_from >= Some(self.issue.updated)
    }

    pub(crate) fn form(&self) -> Option<&Form> {
        self.content.as_ref()?.form.as_ref()
    }

    /// What is in a field that has no place of its own.
    pub(crate) fn other_value(&self, field_id: &str) -> Option<&FieldValue> {
        let fields = self.content.as_ref()?.fields.as_ref()?;
        let filled = fields.iter().find(|filled| filled.field.id == field_id)?;
        Some(&filled.value)
    }

    /// Leaves only those fields of the status changes that the issue does not have yet. Only for
    /// showing them: the saved ones must stay complete, because a field can become empty again.
    pub(crate) fn ask_only_for_missing(&mut self) {
        let mut transitions = self.transitions.take();
        let is_missing = |asked: &FormField| self.value_of(&asked.field.id).is_none();
        for transition in transitions.iter_mut().flatten() {
            if let Some(optional) = &mut transition.optional {
                optional.retain(is_missing);
            }
            if transition.fields.is_empty() {
                // An older version has saved it, without telling what Jira requires.
                transition.has_unknown_form |= mem::take(&mut transition.needs_input);
                continue;
            }
            let fields = &mut transition.fields;
            fields.retain(is_missing);
            transition.needs_input = needs_browser(fields);
        }
        self.transitions = transitions;
    }
}

/// Whether Fettle cannot fill in one of the fields.
pub(crate) fn needs_browser(fields: &[FormField]) -> bool {
    let mut kinds = fields.iter().map(|required| required.field.kind);
    kinds.any(|kind| kind == FieldType::Other)
}

/// A field that contains something.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct FilledField {
    #[serde(flatten)]
    pub field: Field,
    #[serde(deserialize_with = "read_value")]
    pub value: FieldValue,
}

/// A newer version of Fettle can have saved a kind of value that this one does not know.
fn read_value<'de, D: Deserializer<'de>>(value: D) -> Result<FieldValue, D::Error> {
    let value = Value::deserialize(value)?;
    Ok(serde_json::from_value(value).unwrap_or(FieldValue::Unreadable))
}

/// What the user can change in one issue.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Form {
    pub fields: Vec<FormField>,
    /// Whether there is anything to change at all, also in fields that have their own place.
    pub can_edit: bool,
    /// Belongs to another issue of the same project and type, which can have other rules. Better
    /// than nothing until the form of the issue itself is loaded.
    #[serde(default)]
    pub is_general: bool,
    /// Only on the way from Jira to the database, which saves them once for all issues of the same
    /// project and type.
    #[serde(skip)]
    pub options: Option<Options>,
}

/// One of the tabs over which Jira's own page of an issue spreads the fields.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct FieldTab {
    pub name: String,
    /// The IDs of its fields, in the order of Jira.
    pub fields: Vec<String>,
}

/// What the user can choose from, by the ID of the field.
pub type Options = BTreeMap<String, Vec<FieldOption>>;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FieldOption {
    #[serde(flatten)]
    pub choice: Choice,
    /// Only in a cascade.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub below: Vec<Choice>,
    /// Only for versions.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub is_released: Option<bool>,
}

impl From<Choice> for FieldOption {
    fn from(choice: Choice) -> Self {
        Self {
            choice,
            below: Vec::new(),
            is_released: None,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FormField {
    #[serde(flatten)]
    pub field: Field,
    /// It must not be empty.
    pub is_required: bool,
    /// Jira has named options that nobody should choose any more.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub has_retired_options: bool,
}

/// How Jira stores a field. The value alone does not tell.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum FieldType {
    Text,
    /// Several lines with formatting.
    LongText,
    Number,
    Date,
    DateTime,
    Url,
    Person,
    People,
    /// One option of a list.
    Choice,
    Choices,
    /// An option and one of the options below it.
    Cascade,
    Labels,
    Group,
    Groups,
    Version,
    Versions,
    Components,
    Project,
    Sprint,
    Team,
    TimeTracking,
    /// Everything that Fettle can only show, such as the fields of other apps. Also what a newer
    /// version has saved.
    #[serde(other)]
    Other,
}

impl FieldType {
    /// Whether a list has room for it.
    pub(crate) fn fits_lists(self) -> bool {
        !matches!(self, Self::LongText | Self::TimeTracking | Self::Other)
    }

    pub(crate) fn is_person(self) -> bool {
        matches!(self, Self::Person | Self::People)
    }

    /// Whether the user could have entered this value.
    pub(crate) fn fits(self, value: &FieldValue) -> bool {
        match value {
            FieldValue::Text(_) => self == Self::Text,
            FieldValue::LongText(_) => self == Self::LongText,
            FieldValue::Number(_) => self == Self::Number,
            FieldValue::Date(_) => self == Self::Date,
            FieldValue::Time(_) => self == Self::DateTime,
            FieldValue::Url(_) => self == Self::Url,
            FieldValue::People(_) => self.is_person(),
            FieldValue::TimeTracking { .. } => self == Self::TimeTracking,
            FieldValue::Choices(_) => matches!(
                self,
                Self::Choice
                    | Self::Choices
                    | Self::Cascade
                    | Self::Labels
                    | Self::Group
                    | Self::Groups
                    | Self::Version
                    | Self::Versions
                    | Self::Components
                    | Self::Project
                    | Self::Sprint
                    | Self::Team
            ),
            FieldValue::Unreadable => false,
        }
    }

    /// Whether the user adds and removes values one by one.
    pub(crate) fn has_several(self) -> bool {
        matches!(
            self,
            Self::People
                | Self::Choices
                | Self::Labels
                | Self::Groups
                | Self::Versions
                | Self::Components
        )
    }
}

/// What a field contains. Never empty, because Fettle leaves out such fields.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", content = "content", rename_all = "camelCase")]
pub enum FieldValue {
    Text(String),
    /// In the Atlassian Document Format.
    LongText(Value),
    Number(Number),
    Date(Date),
    Time(Timestamp),
    Url(String),
    People(Vec<Person>),
    /// For a cascade, the second one is below the first one.
    Choices(Vec<Choice>),
    #[serde(rename_all = "camelCase")]
    TimeTracking {
        estimate: Option<String>,
        remaining: Option<String>,
        spent: Option<String>,
    },
    /// Only Jira can show it.
    Unreadable,
}

/// Something with a name that Jira knows by its ID, such as an option, a version or a group.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Choice {
    pub id: String,
    pub name: String,
}

/// People first, then by name.
pub(crate) fn sort(fields: &mut [FilledField]) {
    fields.sort_by_cached_key(|FilledField { field, value }| {
        let is_other = !matches!(value, FieldValue::People(_));
        (is_other, field.name.to_lowercase(), field.id.clone())
    });
}

impl FieldValue {
    pub(crate) fn people(&self) -> &[Person] {
        match self {
            Self::People(people) => people,
            _ => &[],
        }
    }

    /// Whether the user has to write it.
    pub(crate) fn is_text(&self) -> bool {
        matches!(self, Self::Text(_) | Self::LongText(_))
    }

    /// The people or choices, if the field contains any.
    pub(crate) fn entries(&self) -> Vec<Choice> {
        match self {
            Self::People(people) => people.iter().cloned().map(Choice::from).collect(),
            Self::Choices(choices) => choices.clone(),
            _ => Vec::new(),
        }
    }

    /// `None` when there are no entries.
    pub(crate) fn from_entries(kind: FieldType, entries: Vec<Choice>) -> Option<Self> {
        if entries.is_empty() {
            return None;
        }
        Some(match kind {
            FieldType::Person | FieldType::People => {
                Self::People(entries.into_iter().map(Person::from).collect())
            }
            _ => Self::Choices(entries),
        })
    }

    /// In one line, for a sentence. `None` when that is not possible.
    pub(crate) fn short_text(&self) -> Option<String> {
        match self {
            Self::Text(text) | Self::Url(text) => Some(text.clone()),
            Self::Number(number) => Some(number.to_string()),
            Self::Date(date) => Some(date.to_string()),
            Self::People(_) | Self::Choices(_) => {
                let names: Vec<_> = self.entries().into_iter().map(|entry| entry.name).collect();
                Some(names.join(", "))
            }
            Self::LongText(_) | Self::Time(_) | Self::TimeTracking { .. } | Self::Unreadable => {
                None
            }
        }
    }
}

impl From<Person> for Choice {
    fn from(Person { id, name, .. }: Person) -> Self {
        Self { id, name }
    }
}

impl From<Choice> for Person {
    fn from(Choice { id, name }: Choice) -> Self {
        Self {
            id,
            name,
            picture: None,
        }
    }
}
