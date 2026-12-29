//! The fields of an issue that have no place of their own in Fettle, such as those that a team has
//! added. Fettle knows the types of these fields, but never a single field.

use jiff::{Timestamp, civil::Date};
use serde::{Deserialize, Deserializer, Serialize};
use serde_json::{Number, Value};

use crate::issue::Person;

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
}
