//! Changes the user makes in Fettle, from the key press until Jira has them.

use std::{
    collections::BTreeSet,
    mem::{self, discriminant},
    ops::Deref,
};

use jiff::{Timestamp, civil::Date};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

use crate::{
    emojis::emoji_text,
    fields::{Choice, DUE, Field, FieldValue, FilledField, NO_TIME, REPORTER, sort},
    issue::{Issue, IssueDetails, Parent, Person, Priority, Resolution, Status},
};

/// Stands for a picture in an unfinished text until Jira has the file, see `src/editor/pictures.ts`.
const UNFINISHED_PICTURE: &str = "fettlePicture";

/// Whether a text in it still waits for a picture, so that Jira must not get it.
pub fn has_unfinished_picture(value: &impl Serialize) -> bool {
    fn is_in(value: &Value) -> bool {
        match value {
            Value::Object(node) => {
                node.get("type")
                    .is_some_and(|kind| kind == UNFINISHED_PICTURE)
                    || node.values().any(is_in)
            }
            Value::Array(nodes) => nodes.iter().any(is_in),
            _ => false,
        }
    }
    serde_json::to_value(value).is_ok_and(|value| is_in(&value))
}

/// What the user wants an issue to look like.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "field", content = "value", rename_all = "camelCase")]
pub enum Edit {
    Status(NewStatus),
    /// `None` removes the assignee.
    Assignee(Option<Person>),
    Comment(NewComment),
    CommentText(CommentText),
    Summary(String),
    /// Rich text in the Atlassian Document Format.
    Description(Option<Value>),
    Priority(Option<Priority>),
    Labels(LabelChange),
    Due(Option<Date>),
    Parent(Option<Parent>),
    /// Whether the user watches the issue. Jira also decides this on its own, for example after a
    /// comment, so the latest choice always gets sent and nothing counts as a conflict.
    Watching(bool),
    /// A field that Fettle only knows by its type, or the reporter.
    Field(FieldEdit),
    /// The same for a field that can contain several values.
    Entries(EntriesEdit),
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct FieldEdit {
    #[serde(flatten)]
    pub field: Field,
    /// `None` empties the field.
    pub value: Option<FieldValue>,
}

/// Only what the user has changed, like for labels.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct EntriesEdit {
    #[serde(flatten)]
    pub field: Field,
    pub added: Vec<Choice>,
    pub removed: Vec<Choice>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct NewStatus {
    #[serde(flatten)]
    pub status: Status,
    /// Needed when the transition lists resolutions.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub resolution: Option<Resolution>,
    /// What the user has filled in because a transition asks for it. It reaches Jira even if the
    /// status is reached without it.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub fields: Vec<FilledField>,
}

impl NewStatus {
    /// Adds those fields that this one does not have.
    pub(crate) fn keep(&mut self, others: Vec<FilledField>) {
        for other in others {
            if self.value_of(&other.field.id).is_none() {
                self.fields.push(other);
            }
        }
    }

    pub(crate) fn value_of(&self, field_id: &str) -> Option<&FieldValue> {
        let filled = self
            .fields
            .iter()
            .find(|filled| filled.field.id == field_id)?;
        Some(&filled.value)
    }

    fn set(&mut self, field: &Field, value: Option<FieldValue>) {
        self.fields.retain(|filled| filled.field.id != field.id);
        self.fields.extend(value.map(|value| FilledField {
            field: field.clone(),
            value,
        }));
    }

    pub(crate) fn has_resolution(&self, resolution: &Resolution) -> bool {
        self.resolution
            .as_ref()
            .is_some_and(|own| own.id == resolution.id)
    }

    /// What the user knows about the issue once this change is in Jira.
    pub(crate) fn add_to(&self, before: &mut Self) {
        before.status = self.status.clone();
        before.resolution = self.resolution.clone();
        for FilledField { field, value } in &self.fields {
            before.set(field, Some(value.clone()));
        }
    }

    /// What the user knows about the issue once Jira has refused this change. That includes what
    /// has arrived nevertheless and the one change of someone else that a conflict names, but
    /// no others, so that trying again does not silently replace them.
    pub(crate) fn after_refusal(
        &self,
        before: &mut Self,
        in_jira: &IssueDetails,
        is_conflict: bool,
    ) {
        let status = &in_jira.issue.status;
        let mut is_unnamed = is_conflict;
        if status.id == self.id {
            before.status = status.clone();
        } else if is_unnamed && status.id != before.id {
            before.status = status.clone();
            is_unnamed = false;
        }
        if let Some(now) = &in_jira.resolution
            && self.resolution.is_some()
            && (status.id == self.id || before.resolution.is_some())
            && !before.has_resolution(now)
            && (self.has_resolution(now) || mem::take(&mut is_unnamed))
        {
            before.resolution = Some(now.clone());
        }
        for FilledField { field, value } in &self.fields {
            let now = in_jira.value_of(&field.id);
            let is_known = is_same_content(now.as_ref(), before.value_of(&field.id));
            if is_same_content(now.as_ref(), Some(value))
                || (!is_known && mem::take(&mut is_unnamed))
            {
                before.set(field, now);
            }
        }
    }

    /// What Jira had before this change and a later one, by what each of them started with. The
    /// later one can have started with the values of this one, which are not from Jira.
    pub(crate) fn before_both(&self, own: Option<Edit>, later: Option<Edit>) -> Option<Edit> {
        match (own, later) {
            (Some(Edit::Status(mut before)), Some(Edit::Status(mut later))) => {
                let is_own = |filled: &FilledField| self.value_of(&filled.field.id).is_some();
                // What the user has seen first is only about the fields that this one replaces.
                before.fields.retain(is_own);
                later.fields.retain(|filled| !is_own(filled));
                before.keep(later.fields);
                before.resolution = before.resolution.or(later.resolution);
                Some(Edit::Status(before))
            }
            (own, _) => own,
        }
    }
}

impl From<Status> for NewStatus {
    fn from(status: Status) -> Self {
        Self {
            status,
            resolution: None,
            fields: Vec::new(),
        }
    }
}

impl Deref for NewStatus {
    type Target = Status;

    fn deref(&self) -> &Status {
        &self.status
    }
}

/// A comment that Jira does not have yet. Older versions of Fettle have saved it as plain text.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(from = "SavedComment")]
pub struct NewComment {
    /// Rich text in the Atlassian Document Format.
    pub body: Value,
    /// `None` when the user was not asked, because the issue did not seem to belong to a service
    /// project. If it does, only the team gets to see the comment.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub audience: Option<Audience>,
    /// The first comment of the thread that this one replies to.
    #[serde(rename = "parentId", skip_serializing_if = "Option::is_none")]
    pub parent_id: Option<String>,
}

/// What becomes of a comment that Jira has.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CommentText {
    pub id: String,
    /// Rich text in the Atlassian Document Format. `None` deletes the comment.
    pub body: Option<Value>,
    /// Whether the text was written for the team. It never changes who can read the comment, but
    /// must not go into one that has become public.
    pub is_internal: bool,
}

/// Who can read a comment in a service project.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Audience {
    Team,
    Customers,
}

#[derive(Deserialize)]
#[serde(untagged)]
enum SavedComment {
    PlainText(String),
    Document {
        body: Value,
        audience: Option<Audience>,
        #[serde(rename = "parentId")]
        parent_id: Option<String>,
    },
}

impl From<SavedComment> for NewComment {
    fn from(saved: SavedComment) -> Self {
        match saved {
            SavedComment::PlainText(text) => text.as_str().into(),
            SavedComment::Document {
                body,
                audience,
                parent_id,
            } => Self {
                body,
                audience,
                parent_id,
            },
        }
    }
}

impl From<&str> for NewComment {
    fn from(text: &str) -> Self {
        Self {
            body: document(text),
            audience: None,
            parent_id: None,
        }
    }
}

/// Only what the user has changed, so that labels added by others stay.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct LabelChange {
    pub added: Vec<String>,
    pub removed: Vec<String>,
}

/// The same without a change of the status.
impl From<&FilledField> for Edit {
    fn from(FilledField { field, value }: &FilledField) -> Self {
        let mut entries = value.entries().into_iter();
        match (field.id.as_str(), value) {
            ("assignee", FieldValue::People(people)) => Self::Assignee(people.first().cloned()),
            ("priority", FieldValue::Choices(_)) => Self::Priority(
                entries
                    .next()
                    .map(|Choice { id, name }| Priority { id, name }),
            ),
            ("labels", FieldValue::Choices(_)) => Self::Labels(LabelChange {
                added: entries.map(|label| label.id).collect(),
                removed: Vec::new(),
            }),
            ("description", FieldValue::LongText(text)) => Self::Description(Some(text.clone())),
            (DUE, FieldValue::Date(due)) => Self::Due(Some(*due)),
            _ => Self::Field(FieldEdit {
                field: field.clone(),
                value: Some(value.clone()),
            }),
        }
    }
}

impl Edit {
    /// What the issue has now in the field this edit is about. `None` for edits that replace
    /// nothing, such as comments and labels.
    pub(crate) fn current(&self, details: &IssueDetails) -> Option<Self> {
        let issue = &details.issue;
        Some(match self {
            Self::Status(new) => {
                let fields = new.fields.iter().filter_map(|FilledField { field, .. }| {
                    Some(FilledField {
                        field: field.clone(),
                        value: details.value_of(&field.id)?,
                    })
                });
                Self::Status(NewStatus {
                    status: issue.status.clone(),
                    resolution: details.resolution.clone(),
                    fields: fields.collect(),
                })
            }
            Self::Assignee(_) => Self::Assignee(issue.assignee.clone()),
            Self::Summary(_) => Self::Summary(issue.summary.clone()),
            Self::Description(_) => Self::Description(details.description.clone()),
            Self::Priority(_) => Self::Priority(issue.priority.clone()),
            Self::Due(_) => Self::Due(issue.fields.due),
            Self::Parent(_) => Self::Parent(issue.fields.parent.clone()),
            Self::Field(FieldEdit { field, .. }) => Self::Field(FieldEdit {
                field: field.clone(),
                value: details.value_of(&field.id),
            }),
            // The saved issue does not have all comments, so only a request for this one can tell.
            Self::CommentText(_) => return None,
            Self::Comment(_) | Self::Labels(_) | Self::Entries(_) | Self::Watching(_) => {
                return None;
            }
        })
    }

    fn is_same_field(&self, other: &Self) -> bool {
        match self {
            // Every one of them stands for itself.
            Self::Comment(_) | Self::Labels(_) => false,
            Self::Entries(edit) => {
                matches!(other, Self::Entries(other) if edit.is_about_the_same(other))
            }
            Self::Field(edit) => {
                matches!(other, Self::Field(other) if edit.field.id == other.field.id)
            }
            Self::CommentText(text) => {
                matches!(other, Self::CommentText(other) if text.id == other.id)
            }
            _ => discriminant(self) == discriminant(other),
        }
    }

    pub(crate) fn has_entries_of_same_field(&self, other: &Self) -> bool {
        matches!((self, other), (Self::Entries(a), Self::Entries(b)) if a.field.id == b.field.id)
    }

    /// Compares by ID, because names can be renamed at any time.
    pub(crate) fn is_same_value(&self, other: Option<&Self>) -> bool {
        match (self, other) {
            (Self::Status(a), Some(Self::Status(b))) => {
                let mut fields = a.fields.iter();
                a.id == b.id
                    && a.resolution
                        .as_ref()
                        .is_none_or(|own| b.has_resolution(own))
                    && fields.all(|FilledField { field, value }| {
                        is_same_content(Some(value), b.value_of(&field.id))
                    })
            }
            (Self::Assignee(a), Some(Self::Assignee(b))) => {
                a.as_ref().map(|person| &person.id) == b.as_ref().map(|person| &person.id)
            }
            (Self::Priority(a), Some(Self::Priority(b))) => {
                a.as_ref().map(|priority| &priority.id) == b.as_ref().map(|priority| &priority.id)
            }
            (Self::Parent(a), Some(Self::Parent(b))) => {
                a.as_ref().map(|parent| &parent.id) == b.as_ref().map(|parent| &parent.id)
            }
            (Self::Summary(a), Some(Self::Summary(b))) => a == b,
            (Self::Description(a), Some(Self::Description(b))) => {
                a.as_ref().map(essence) == b.as_ref().map(essence)
            }
            (Self::CommentText(a), Some(Self::CommentText(b))) => {
                a.id == b.id && a.body.as_ref().map(essence) == b.body.as_ref().map(essence)
            }
            (Self::Due(a), Some(Self::Due(b))) => a == b,
            (Self::Watching(a), Some(Self::Watching(b))) => a == b,
            (Self::Field(a), Some(Self::Field(b))) => {
                a.field.id == b.field.id && is_same_content(a.value.as_ref(), b.value.as_ref())
            }
            _ => false,
        }
    }

    /// Whether Jira has the edit already.
    pub(crate) fn is_in(&self, details: &IssueDetails) -> bool {
        match self {
            Self::Labels(LabelChange { added, removed }) => {
                let labels = &details.issue.fields.labels;
                added.iter().all(|label| labels.contains(label))
                    && !removed.iter().any(|label| labels.contains(label))
            }
            Self::Entries(EntriesEdit {
                field,
                added,
                removed,
            }) => {
                let entries = entries_in(details, field);
                added.iter().all(|entry| contains(&entries, entry))
                    && !removed.iter().any(|entry| contains(&entries, entry))
            }
            Self::Watching(is_watching) => {
                let watching = details.issue.fields.watching;
                watching.is_some_and(|now| now.is_watching == *is_watching)
            }
            _ => self.is_same_value(self.current(details).as_ref()),
        }
    }

    /// Whether a rejected edit contains something that neither the issue in Jira nor the `newer`
    /// edit of the same field has. Such an edit is only thrown away when the user says so.
    /// `in_jira` is `None` when nobody knows what Jira has. Outdated details do not count either.
    pub(crate) fn would_get_lost(&self, newer: &Self, in_jira: Option<&IssueDetails>) -> bool {
        match (self, newer) {
            (Self::Summary(_) | Self::Description(_) | Self::Comment(_), _) => true,
            (Self::CommentText(text), _) => text.body.is_some(),
            (Self::Field(edit), _) => edit.value.as_ref().is_some_and(FieldValue::is_text),
            (Self::Status(old), Self::Status(new)) => {
                old.fields.iter().any(|FilledField { field, value }| {
                    let is_known = |issue: &&IssueDetails| {
                        let is_in_details =
                            field.id == "description" || issue.other_value(&field.id).is_some();
                        issue.is_current() || !is_in_details
                    };
                    let saved = in_jira
                        .filter(is_known)
                        .and_then(|issue| issue.value_of(&field.id));
                    let has_arrived = is_same_content(saved.as_ref(), Some(value));
                    let is_replaced = !value.is_text() && new.value_of(&field.id).is_some();
                    !has_arrived && !is_replaced
                })
            }
            _ => false,
        }
    }

    /// Whether one of them would replace a text of the other with something else, or empty or delete
    /// it. Both can also be filled in for a status.
    pub(crate) fn is_about_the_same_text(&self, other: &Self) -> bool {
        match (self, other) {
            (Self::Status(new), _) => {
                let mut fields = new.fields.iter().map(Self::from);
                fields.any(|field| field.is_about_the_same_text(other))
            }
            (_, Self::Status(_)) => other.is_about_the_same_text(self),
            _ => {
                self.is_same_field(other)
                    && !self.is_same_value(Some(other))
                    && (self.would_get_lost(other, None) || other.would_get_lost(self, None))
            }
        }
    }

    /// Shows the edit on the issue, as far as lists know it.
    pub(crate) fn apply_to(&self, issue: &mut Issue) {
        match self {
            Self::Status(new) => {
                issue.status = new.status.clone();
                for filled in &new.fields {
                    Self::from(filled).apply_to(issue);
                }
            }
            Self::Assignee(assignee) => issue.assignee = assignee.clone(),
            Self::Summary(summary) => issue.summary = summary.clone(),
            Self::Priority(priority) => issue.priority = priority.clone(),
            Self::Due(due) => issue.fields.due = *due,
            Self::Parent(parent) => issue.fields.parent = parent.clone(),
            Self::Labels(LabelChange { added, removed }) => {
                let labels = &mut issue.fields.labels;
                labels.retain(|label| !removed.contains(label) && !added.contains(label));
                labels.extend(added.iter().cloned());
            }
            Self::Field(FieldEdit { field, value }) if field.id == REPORTER => {
                let people = value.as_ref().map_or(&[][..], FieldValue::people);
                issue.fields.reporter = people.first().cloned();
            }
            Self::Field(FieldEdit { field, value }) => {
                if let Some(known) = issue.fields.others.get_mut(&field.id) {
                    known.clone_from(value);
                }
            }
            Self::Entries(edit) => {
                if let Some(known) = issue.fields.others.get_mut(&edit.field.id) {
                    *known = edit.apply_to(known.as_ref());
                }
            }
            Self::Watching(is_watching) => {
                if let Some(now) = &mut issue.fields.watching
                    && now.is_watching != *is_watching
                {
                    now.is_watching = *is_watching;
                    let change = if *is_watching { 1 } else { -1 };
                    now.count = now.count.saturating_add_signed(change);
                }
            }
            Self::Comment(_) | Self::CommentText(_) | Self::Description(_) => {}
        }
    }

    /// Like `apply_to`, with everything that only the page of the issue shows. Comments need more
    /// than the edit.
    pub(crate) fn apply_to_details(&self, details: &mut IssueDetails) {
        self.apply_to(&mut details.issue);
        match self {
            Self::Description(description) => details.description = description.clone(),
            Self::Field(FieldEdit { field, value }) if field.id != REPORTER => {
                set_value(details, field, value.clone());
            }
            Self::Status(new) => {
                for filled in &new.fields {
                    Self::from(filled).apply_to_details(details);
                }
            }
            Self::Entries(edit) => {
                let value = edit.apply_to(details.other_value(&edit.field.id));
                set_value(details, &edit.field, value);
            }
            _ => {}
        }
    }
}

impl EntriesEdit {
    /// Whether both add or remove exactly the same entries.
    fn is_about_the_same(&self, other: &Self) -> bool {
        let ids = |edit: &Self| -> BTreeSet<String> {
            let entries = edit.added.iter().chain(&edit.removed);
            entries.map(|entry| entry.id.clone()).collect()
        };
        self.field.id == other.field.id && ids(self) == ids(other)
    }

    pub(crate) fn apply_to(&self, value: Option<&FieldValue>) -> Option<FieldValue> {
        let mut entries = value.map_or_else(Vec::new, FieldValue::entries);
        entries.retain(|entry| !contains(&self.removed, entry) && !contains(&self.added, entry));
        entries.extend(self.added.iter().cloned());
        FieldValue::from_entries(self.field.kind, entries)
    }
}

fn entries_in(details: &IssueDetails, field: &Field) -> Vec<Choice> {
    details
        .other_value(&field.id)
        .map_or_else(Vec::new, FieldValue::entries)
}

pub(crate) fn contains(entries: &[Choice], entry: &Choice) -> bool {
    entries.iter().any(|other| other.id == entry.id)
}

/// Does nothing while the fields are not loaded. Otherwise it would look as if they were.
fn set_value(details: &mut IssueDetails, field: &Field, value: Option<FieldValue>) {
    let content = details.content.as_mut();
    let Some(fields) = content.and_then(|content| content.fields.as_mut()) else {
        return;
    };
    fields.retain(|filled| filled.field.id != field.id);
    fields.extend(value.map(|value| FilledField {
        field: field.clone(),
        value,
    }));
    sort(fields);
}

pub(crate) fn is_same_content(a: Option<&FieldValue>, b: Option<&FieldValue>) -> bool {
    let (Some(a), Some(b)) = (a, b) else {
        return a.is_none() && b.is_none();
    };
    // Jira does not keep the order.
    let ids = |value: &FieldValue| -> BTreeSet<String> {
        value.entries().into_iter().map(|entry| entry.id).collect()
    };
    match (a, b) {
        (FieldValue::People(_), FieldValue::People(_))
        | (FieldValue::Choices(_), FieldValue::Choices(_)) => ids(a) == ids(b),
        (FieldValue::LongText(a), FieldValue::LongText(b)) => essence(a) == essence(b),
        // The window sends 1 where Jira has sent 1.0.
        (FieldValue::Number(a), FieldValue::Number(b)) => a.as_f64() == b.as_f64(),
        // Nobody can change how much time was spent this way.
        (
            FieldValue::TimeTracking {
                estimate: estimate_a,
                remaining: remaining_a,
                ..
            },
            FieldValue::TimeTracking {
                estimate: estimate_b,
                remaining: remaining_b,
                ..
            },
        ) => {
            // An estimate that was cleared is missing in Jira afterwards.
            let time = |time: &Option<String>| time.clone().filter(|time| time != NO_TIME);
            (time(estimate_a), time(remaining_a)) == (time(estimate_b), time(remaining_b))
        }
        _ => a == b,
    }
}

/// An edit of one of several issues that change together.
#[derive(Debug, Clone, Deserialize)]
pub struct IssueEdit {
    pub id: String,
    pub edit: Edit,
    /// What the field contained when the user began to edit it.
    pub before: Option<Edit>,
}

/// An edit that Jira does not have yet.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Change {
    pub id: i64,
    /// The Jira account it was made with.
    pub account: String,
    pub issue_id: String,
    pub issue_key: String,
    pub edit: Edit,
    /// What the field contained when the user changed it. If Jira has something else by now,
    /// someone else was faster.
    pub before: Option<Edit>,
    /// Counts how often the user has replaced the edit.
    pub revision: i64,
    /// How often sending it failed, including failures before the write.
    pub attempts: u32,
    /// A write has started and Jira may have it already.
    pub may_have_arrived: bool,
    /// Jira has the comment for certain, but not its formatting.
    pub has_arrived: bool,
    pub created: Timestamp,
}

impl Change {
    /// Whether both set the same field of the same issue.
    pub(crate) fn is_about_the_same(&self, other: &Self) -> bool {
        self.issue_id == other.issue_id && self.edit.is_same_field(&other.edit)
    }

    /// Marks a comment in Jira, so that Fettle recognizes it after a lost response.
    pub(crate) fn mark(&self) -> String {
        format!("{}-{}", self.created.as_millisecond(), self.id)
    }
}

/// Why a change did not reach Jira.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Rejection {
    pub reason: String,
    /// Someone else changed the same field, so trying again would replace their change.
    pub is_conflict: bool,
    /// Jira requires more for this status than the user has filled in.
    #[serde(default, alias = "needsResolution")]
    pub is_incomplete: bool,
    /// Jira has the comment already, but without its formatting, or may have it. Another one could
    /// repeat it.
    #[serde(default)]
    pub has_arrived: bool,
    /// What Jira had instead when someone else changed or deleted a comment. The saved issue does
    /// not have all of them.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub in_jira: Option<Box<Edit>>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RejectedChange {
    pub id: i64,
    pub issue_id: String,
    pub issue_key: String,
    pub edit: Edit,
    /// See `Change`.
    pub before: Option<Edit>,
    #[serde(flatten)]
    pub rejection: Rejection,
}

/// The fields that take a while to write.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum DraftField {
    Summary,
    Description,
    Comment,
    /// The ID of a field that Fettle only knows by its type, or `status:` and the ID of a status
    /// for its form.
    #[serde(untagged)]
    Field(String),
}

/// A text or the form of a status that the user has not finished yet.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Draft {
    /// Without formatting. Older versions of Fettle know only this.
    pub text: String,
    /// The same with formatting, for everything except the summary.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub document: Option<Value>,
    /// Only for a comment in a service project.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub audience: Option<Audience>,
    /// Only for the form of a status, which has no text.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub status: Option<NewStatus>,
    /// What the issue had in the fields of this form when the user first opened it. `None` when an
    /// older version of Fettle has saved it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub base: Option<Vec<FilledField>>,
    /// What the field contained when the user began to write. `None` for a comment. For the form of
    /// a status, the rejected change that it started with.
    pub before: Option<Edit>,
}

/// Everything about unsent changes that the UI shows outside of the issues.
#[derive(Debug, Default, PartialEq, Eq, Serialize)]
pub struct Changes {
    /// The number of changes Fettle still has to send.
    pub waiting: usize,
    pub rejected: Vec<RejectedChange>,
}

/// Plain text in the Atlassian Document Format. An empty line starts a new paragraph.
pub(crate) fn document(text: &str) -> Value {
    let paragraph = |text: &str| {
        let lines = text.lines().map(|line| {
            // Jira does not accept empty text.
            (!line.is_empty()).then(|| json!({ "type": "text", "text": line }))
        });
        let mut content = Vec::new();
        for (index, line) in lines.enumerate() {
            if index > 0 {
                content.push(json!({ "type": "hardBreak" }));
            }
            content.extend(line);
        }
        json!({ "type": "paragraph", "content": content })
    };
    let paragraphs: Vec<_> = text.split("\n\n").map(paragraph).collect();
    json!({ "type": "doc", "version": 1, "content": paragraphs })
}

/// Text without formatting, for people.
pub(crate) fn readable_text(node: &Value) -> String {
    plain_text_with(node, &|node| match node["type"].as_str() {
        Some("emoji") => emoji_text(&node["attrs"]),
        _ => attribute(node, &NAMES),
    })
}

/// Text without formatting, for requests that accept nothing else. Fettle recognizes a comment by
/// it after a lost response, so another version must not write the same document differently.
pub(crate) fn plain_text(node: &Value) -> String {
    plain_text_with(node, &|node| attribute(node, &NAMES))
}

/// Older versions sent only the text attribute of inline nodes to the service desk.
pub(crate) fn legacy_plain_text(node: &Value) -> String {
    plain_text_with(node, &|node| attribute(node, &["text"]))
}

/// The attributes with which mentions, links and the like name themselves.
const NAMES: [&str; 4] = ["text", "shortName", "url", "alt"];

fn attribute<'a>(node: &'a Value, names: &[&str]) -> &'a str {
    let mut names = names.iter();
    names
        .find_map(|&name| node["attrs"][name].as_str())
        .unwrap_or_default()
}

/// `name` returns the text of a node without content.
fn plain_text_with(node: &Value, name: &dyn Fn(&Value) -> &str) -> String {
    let children = node["content"].as_array().map_or(&[][..], Vec::as_slice);
    let text = || children.iter().map(|child| plain_text_with(child, name));
    match node["type"].as_str() {
        Some("text") => node["text"].as_str().unwrap_or_default().to_owned(),
        Some("hardBreak") => "\n".to_owned(),
        Some("paragraph" | "heading" | "taskItem" | "codeBlock") => text().collect(),
        _ if children.is_empty() => name(node).to_owned(),
        kind => {
            let separator = if kind == Some("doc") { "\n\n" } else { "\n" };
            let blocks: Vec<_> = text().collect();
            blocks.join(separator)
        }
    }
}

/// What a document means, without the parts that nobody sees and that Jira adds or reorders on its
/// own. Everything else counts, also what Fettle does not know.
fn essence(node: &Value) -> Value {
    let Value::Object(parts) = node else {
        return exact(node);
    };
    let parts = parts.iter().filter_map(|(name, value)| {
        let value = match (name.as_str(), value) {
            ("attrs", Value::Object(attrs)) => attrs
                .iter()
                .filter(|(name, value)| *name != "localId" && !is_nothing(value))
                .map(|(name, value)| (name.clone(), exact(value)))
                .collect(),
            ("content", Value::Array(nodes)) => nodes.iter().map(essence).collect(),
            ("marks", Value::Array(marks)) => {
                let mut marks: Vec<_> = marks.iter().map(essence).collect();
                marks.sort_by_cached_key(Value::to_string);
                marks.into()
            }
            _ => exact(value),
        };
        let is_part = matches!(name.as_str(), "attrs" | "content" | "marks");
        (!is_part || !is_nothing(&value)).then(|| (name.clone(), value))
    });
    parts.collect()
}

/// The window sends 1 where Jira has sent 1.0.
fn exact(value: &Value) -> Value {
    match value {
        // Above 2^53, neighboring integers can round to the same float.
        Value::Number(number) => match number.as_i64() {
            Some(n) if n.unsigned_abs() <= 1 << 53 => Value::from(n as f64),
            _ => value.clone(),
        },
        Value::Array(values) => values.iter().map(exact).collect(),
        Value::Object(values) => values
            .iter()
            .map(|(name, value)| (name.clone(), exact(value)))
            .collect(),
        _ => value.clone(),
    }
}

fn is_nothing(value: &Value) -> bool {
    match value {
        Value::Null => true,
        Value::String(text) => text.is_empty(),
        Value::Array(values) => values.is_empty(),
        Value::Object(values) => values.is_empty(),
        _ => false,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn finds_a_picture_that_is_not_attached_yet_anywhere_in_a_text() {
        let text = |kind: &str| {
            let item = json!({ "type": "listItem", "content": [{ "type": kind }] });
            let list = json!({ "type": "bulletList", "content": [item] });
            json!({ "type": "doc", "version": 1, "content": [list] })
        };
        let description = |kind: &str| Edit::Description(Some(text(kind)));
        assert!(has_unfinished_picture(&description("fettlePicture")));
        assert!(!has_unfinished_picture(&description("mediaSingle")));
        let named = Edit::Summary(r#""type": "fettlePicture""#.into());
        assert!(!has_unfinished_picture(&named));
    }

    #[test]
    fn names_the_field_of_a_draft_by_key_or_id() {
        let read = |json: &str| serde_json::from_str::<DraftField>(json).unwrap();
        assert_eq!(read(r#""summary""#), DraftField::Summary);
        let field = DraftField::Field("customfield_106".into());
        assert_eq!(read(r#""customfield_106""#), field);
        assert_eq!(serde_json::to_value(field).unwrap(), "customfield_106");
    }

    #[test]
    fn an_earlier_change_only_knows_the_fields_that_it_replaces() {
        let status = |fields: Value| -> NewStatus {
            let status = json!({ "id": "3", "name": "Done", "category": "done", "fields": fields });
            serde_json::from_value(status).unwrap()
        };
        let filled = |id: &str, text: &str| {
            let value = json!({ "kind": "text", "content": text });
            json!({ "id": id, "name": id, "type": "text", "value": value })
        };
        let earlier = status(json!([filled("notes", "Works")]));
        let own = status(json!([filled("notes", "Old"), filled("reviewer", "Sam")]));
        // The newer form has shown an empty reviewer.
        let both = earlier.before_both(
            Some(Edit::Status(own)),
            Some(Edit::Status(status(json!([])))),
        );
        let expected = status(json!([filled("notes", "Old")]));
        assert_eq!(both, Some(Edit::Status(expected)));
    }

    #[test]
    fn turns_plain_text_into_paragraphs_and_lines() {
        let text = |text: &str| json!({ "type": "text", "text": text });
        let paragraph = |content: Value| json!({ "type": "paragraph", "content": content });

        assert_eq!(
            document("Order tea.\nAnd milk.\n\nThanks"),
            json!({ "type": "doc", "version": 1, "content": [
                paragraph(json!([text("Order tea."), { "type": "hardBreak" }, text("And milk.")])),
                paragraph(json!([text("Thanks")])),
            ] })
        );
    }

    #[test]
    fn reads_comments_and_drafts_of_older_versions() {
        let edit = |json: &str| serde_json::from_str::<Edit>(json).unwrap();
        let old = r#"{"field":"comment","value":"Order tea.\nAnd milk.\n\nThanks"}"#;
        let comment = NewComment::from("Order tea.\nAnd milk.\n\nThanks");
        assert_eq!(edit(old), Edit::Comment(comment));
        let new = Edit::Comment(NewComment {
            audience: Some(Audience::Customers),
            parent_id: Some("7".into()),
            ..NewComment::from("Hello")
        });
        assert_eq!(edit(&serde_json::to_string(&new).unwrap()), new);

        let old = r#"{"text":"Half a sen","before":{"field":"summary","value":"Kettle"}}"#;
        let draft: Draft = serde_json::from_str(old).unwrap();
        assert_eq!(draft.text, "Half a sen");
        assert_eq!(draft.document, None);
        assert_eq!(draft.before, Some(Edit::Summary("Kettle".into())));
        // An unchanged one also stays readable for the older version.
        assert_eq!(serde_json::to_string(&draft).unwrap(), old);
    }

    #[test]
    fn a_description_is_the_same_when_only_hidden_parts_differ() {
        let is_same = |a: &Value, b: &Value| {
            let description = |value: &Value| Edit::Description(Some(value.clone()));
            description(a).is_same_value(Some(&description(b)))
        };
        let read = |json: &str| serde_json::from_str::<Value>(json).unwrap();
        let sent = read(
            r#"{"type":"doc","version":1,"content":[
                {"type":"paragraph","content":[
                    {"type":"text","text":"Ask ","marks":[{"type":"strong"},{"type":"em"}]},
                    {"type":"mention","attrs":{"id":"sam","text":"@Sam"}}]},
                {"type":"paragraph"},
                {"type":"mediaSingle","attrs":{"width":50,"layout":"center"}}]}"#,
        );
        let from_jira = read(
            r#"{"version":1,"content":[
                {"content":[
                    {"text":"Ask ","type":"text","marks":[{"type":"em"},{"type":"strong"}]},
                    {"attrs":{"accessLevel":"","text":"@Sam","id":"sam","localId":"1"},"type":"mention"}],
                  "type":"paragraph","attrs":{"localId":"2"},"marks":[]},
                {"type":"paragraph","content":[],"attrs":{}},
                {"type":"mediaSingle","attrs":{"layout":"center","width":50.0}}],"type":"doc"}"#,
        );
        assert!(is_same(&sent, &from_jira));

        for (from, to) in [
            ("Ask ", "Ask"),
            ("strong", "underline"),
            (r#""id":"sam""#, r#""id":"alex""#),
            (r#""width":50"#, r#""width":51"#),
            (r#""version":1"#, r#""version":2"#),
            (r#"{"type":"paragraph"},"#, ""),
            // Nobody knows what this means, so it counts.
            (r#""layout":"center""#, r#""layout":"center","new":false"#),
        ] {
            let other = sent.to_string();
            assert!(other.contains(from), "{from}");
            assert!(
                !is_same(&sent, &read(&other.replacen(from, to, 1))),
                "{from}"
            );
        }

        assert!(!Edit::Description(Some(sent)).is_same_value(Some(&Edit::Description(None))));
        // The macro decides what its parameters mean, not Fettle.
        let macro_with =
            |id: &str| json!({ "type": "extension", "attrs": { "parameters": { "localId": id } } });
        assert!(!is_same(&macro_with("1"), &macro_with("2")));
        let parameter =
            |id: u64| json!({ "type": "extension", "attrs": { "parameters": { "id": id } } });
        assert!(!is_same(&parameter(1 << 53), &parameter((1 << 53) + 1)));
        assert!(!is_same(&parameter(u64::MAX - 1), &parameter(u64::MAX)));
    }

    #[test]
    fn keeps_exact_widths() {
        let json = r#"{"width":66.66666666666667,"other":33.33333333333333}"#;
        let value: Value = serde_json::from_str(json).unwrap();
        assert!(value.to_string().contains("66.66666666666667"));
        assert!(value.to_string().contains("33.33333333333333"));
    }

    #[test]
    fn turns_a_document_into_plain_text() {
        let text = "Order tea.\nAnd milk.\n\nThanks";
        assert_eq!(plain_text(&document(text)), text);
        let item = |text: &str| json!({ "type": "listItem", "content": document(text)["content"] });
        let mention = json!({ "type": "mention", "attrs": { "id": "sam", "text": "@Sam" } });
        let card = json!({ "type": "inlineCard", "attrs": { "url": "https://tea.example" } });
        let emoji = json!({ "type": "emoji", "attrs": { "shortName": ":tea:" } });
        let document = json!({ "type": "doc", "content": [
            { "type": "paragraph", "content": [mention, emoji, card] },
            { "type": "bulletList", "content": [item("Fill it"), item("Switch it on")] },
        ] });
        assert_eq!(
            plain_text(&document),
            "@Sam:tea:https://tea.example\n\nFill it\nSwitch it on"
        );
    }

    #[test]
    fn only_people_get_characters_for_the_emojis_of_jira() {
        let name = ":check_mark:";
        let attrs = json!({ "id": "atlassian-check_mark", "shortName": name, "text": name });
        let document = json!({ "type": "doc", "content": [{ "type": "paragraph", "content": [
            { "type": "text", "text": "Lid " },
            { "type": "emoji", "attrs": attrs },
        ] }] });
        assert_eq!(readable_text(&document), "Lid ✅");
        assert_eq!(plain_text(&document), "Lid :check_mark:");
    }
}
