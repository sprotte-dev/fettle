//! A new issue, from what Jira asks for until Jira has it.

use std::collections::BTreeMap;

use jiff::Timestamp;
use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::{
    fields::{Field, FieldValue, FilledField, FormField, Options},
    issue::{Kind, Parent, Person, Priority, Project},
};

/// A type of issue that the user can create in a project.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CreateType {
    #[serde(flatten)]
    pub kind: Kind,
    /// An issue belongs below one of the next higher level: subtasks have -1, stories and tasks 0,
    /// epics 1. `None` when Jira does not tell.
    pub level: Option<i32>,
}

/// The fields that have their own place in Fettle. Jira gives them the same names.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum CreateField {
    Summary,
    Description,
    Assignee,
    Priority,
    Labels,
    Parent,
}

/// What Jira asks for when the user creates an issue of a certain type in a project.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CreateForm {
    pub fields: Vec<CreateField>,
    /// Those of `fields` that Jira requires, unless it fills them in with a value that it does not
    /// tell.
    pub required: Vec<CreateField>,
    /// The priorities of this project. Empty when Jira does not list them.
    pub priorities: Vec<Priority>,
    /// All other fields that Fettle can fill in. It only knows them by their type.
    pub others: Vec<FormField>,
    /// What the user can choose for `others`, if Jira lists it.
    pub options: Options,
    /// What Jira fills in when the user does not, by the ID of the field. Only for the description,
    /// the priority and `others`, and only if Jira tells the value.
    #[serde(default)]
    pub defaults: BTreeMap<String, FieldValue>,
    /// The names of required fields that Fettle cannot fill in.
    pub unsupported: Vec<String>,
    /// Jira wants to be told that the user is the reporter.
    pub needs_reporter: bool,
    /// Whether customers can see the issues of the project. `None` when Jira does not tell.
    #[serde(default)]
    pub has_customers: Option<bool>,
}

/// What the user has filled in. Fields that are not on the form are left out.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NewIssue {
    pub project: Project,
    pub kind: Kind,
    pub summary: String,
    /// Rich text in the Atlassian Document Format.
    pub description: Option<Value>,
    pub assignee: Option<Person>,
    pub priority: Option<Priority>,
    pub labels: Vec<String>,
    pub parent: Option<Parent>,
    /// The values of `CreateForm::others`.
    #[serde(default)]
    pub fields: Vec<FilledField>,
    /// Fields of the type `Choice` that stay empty although Jira has a default value for them.
    #[serde(default)]
    pub emptied: Vec<Field>,
    /// See `CreateForm`.
    pub needs_reporter: bool,
}

/// A new issue on its way to Jira. It stays saved until Fettle knows what became of it, so the same
/// issue is never sent again, not even after a restart.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Attempt {
    /// Marks the issue in Jira, so that Fettle recognizes it after a lost response.
    pub mark: String,
    pub project_id: String,
    pub started: Timestamp,
    /// Set when Jira has created the issue, but Fettle could not load it yet.
    #[serde(default)]
    pub issue_id: Option<String>,
}

/// What Fettle keeps about a new issue.
#[derive(Debug, PartialEq, Eq, Serialize)]
pub struct Unfinished {
    pub account: String,
    /// What the window has saved. Only the window knows what is in it.
    pub draft: Option<Value>,
    pub attempt: Option<Attempt>,
}

/// What became of a new issue.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(tag = "result", rename_all = "camelCase")]
pub enum Creation {
    Created {
        key: String,
        /// `None` when Fettle could not load the issue yet.
        id: Option<String>,
    },
    Refused {
        /// Everything that is not about a single field. Can be empty.
        reason: String,
        /// By the name of the field in Jira.
        fields: BTreeMap<String, String>,
    },
    /// The response got lost, so Jira may have the issue.
    Unknown { reason: String },
}
