//! The fields of an issue that have no place of their own in Fettle, such as those that a team has
//! added. Fettle knows the types of these fields, but never a single field.

use std::collections::BTreeMap;

use jiff::{Timestamp, civil::Date};
use serde::{Deserialize, Deserializer, Serialize};
use serde_json::{Number, Value};

use crate::issue::Person;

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

impl Field {
    pub(crate) fn due(name: String) -> Self {
        Self {
            id: DUE.into(),
            name,
            kind: FieldType::Date,
        }
    }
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

/// What the user can choose from, by the ID of the field.
pub type Options = BTreeMap<String, Vec<FieldOption>>;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct FieldOption {
    #[serde(flatten)]
    pub choice: Choice,
    /// Only in a cascade.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub below: Vec<Choice>,
}

impl From<Choice> for FieldOption {
    fn from(choice: Choice) -> Self {
        Self {
            choice,
            below: Vec::new(),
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
