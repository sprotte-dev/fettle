//! What Fettle loads from Jira apart from the issues: lists, projects and boards.

use std::collections::BTreeSet;

use jiff::{Timestamp, civil::Date};
use serde::{Deserialize, Deserializer, Serialize};
use serde_json::Value;

use crate::issue::{Issue, Project, StatusCategory};

/// A list of issues that Fettle keeps up to date.
#[derive(Debug, Clone, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize)]
#[serde(tag = "kind", content = "id", rename_all = "camelCase")]
pub enum ListId {
    /// Assigned to the user.
    Mine,
    /// Every running sprint that contains an issue of the user.
    Sprint,
    /// What others have done lately, see `Store::inbox`.
    Inbox,
    /// Opened lately through the search, a key or a link.
    Recent,
    Project(String),
    /// The issues of a board, in the order Jira shows them.
    Board(String),
    /// What a filter that is saved in Jira finds, in its own order.
    Filter(String),
    /// What this JQL finds, in its own order.
    Query(String),
    /// The releases of a project, by its ID. It contains no issues, see `ProjectChoice`.
    Releases(String),
    /// Every issue with this fix version, however long ago it was done.
    Release(String),
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct IssueList {
    pub issues: Vec<Issue>,
    pub state: ListState,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ListState {
    /// The last time the whole list was compared with Jira. `None` before the first time.
    pub synced: Option<Timestamp>,
    pub is_loading: bool,
    /// Why the list could not be loaded. The saved issues are still shown.
    pub error: Option<String>,
    /// Jira has more issues than Fettle loads.
    pub is_shortened: bool,
    /// The last time all issues were loaded instead of only the changed ones.
    #[serde(default)]
    pub fully_synced: Option<Timestamp>,
    /// When Fettle first began to load the list, or the user last changed a release in it. For a query,
    /// when Fettle last began to load it on the screen. A new time makes the sync drop an answer from
    /// before that.
    #[serde(default)]
    pub touched: Option<Timestamp>,
    /// Issues that can be older than `synced` or missing, because they were saved before they joined
    /// the list or because Jira could not send them.
    #[serde(default)]
    pub outdated: BTreeSet<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProjectChoice {
    #[serde(flatten)]
    pub project: Project,
    /// Whether the user wants to see it in Fettle.
    pub is_chosen: bool,
    pub boards: Vec<Board>,
    /// In the order of Jira, usually the oldest first.
    pub releases: Vec<Release>,
}

/// What Jira calls a version of a project.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Release {
    pub id: String,
    pub project_id: String,
    pub name: String,
    /// Plain text, empty when there is none.
    pub description: String,
    pub start: Option<Date>,
    /// The day of the release, or the one that is planned.
    pub date: Option<Date>,
    pub is_released: bool,
    /// Archived releases keep whether they were released.
    pub is_archived: bool,
    pub issues: ReleaseIssues,
}

/// How many issues a release has in Jira.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ReleaseIssues {
    pub to_do: u64,
    pub in_progress: u64,
    pub done: u64,
}

/// What the user can enter for a new release.
#[derive(Debug, Clone, Default, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NewRelease {
    pub name: String,
    #[serde(default)]
    pub description: String,
    pub start: Option<Date>,
    pub date: Option<Date>,
}

/// Only what the user has changed, so that everything else stays as others have left it.
#[derive(Debug, Clone, Default, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct ReleaseChange {
    pub name: Option<String>,
    pub description: Option<String>,
    /// `Some(None)` removes the day.
    #[serde(deserialize_with = "given")]
    pub start: Option<Option<Date>>,
    #[serde(deserialize_with = "given")]
    pub date: Option<Option<Date>>,
    pub is_released: Option<bool>,
    pub is_archived: Option<bool>,
    /// The ID of the release that gets the unresolved issues of a finished one.
    pub move_open_to: Option<String>,
}

/// Tells an empty value from a missing one.
fn given<'de, D: Deserializer<'de>>(value: D) -> Result<Option<Option<Date>>, D::Error> {
    Deserialize::deserialize(value).map(Some)
}

/// A filter that is saved in Jira.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FilterChoice {
    pub id: String,
    pub name: String,
    /// Whether the user wants to see it in Fettle.
    pub is_chosen: bool,
}

/// A filter that is saved in Fettle.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct View {
    pub id: i64,
    pub name: String,
    /// The list, and how the user filters, sorts and groups it. Only the window reads this.
    pub view: Value,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Board {
    pub id: String,
    pub name: String,
    pub project_id: String,
    pub kind: BoardKind,
    /// From left to right. `None` until the board is opened for the first time.
    pub columns: Option<Vec<Column>>,
    /// The running sprints of a Scrum board.
    pub sprints: Vec<Sprint>,
    /// `None` when Jira shows the board without them.
    pub swimlanes: Option<Swimlanes>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum BoardKind {
    Scrum,
    Kanban,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Column {
    pub name: String,
    /// Can be empty, and can be several.
    pub status_ids: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Sprint {
    pub id: String,
    pub name: String,
    /// Which issues of the board belong to it.
    pub issue_ids: Vec<String>,
    /// The board limit left out some of this sprint's issues.
    #[serde(default)]
    pub is_shortened: bool,
}

/// How Jira divides a board into rows that go across its columns.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "by", rename_all = "camelCase", rename_all_fields = "camelCase")]
pub enum Swimlanes {
    Queries {
        lanes: Vec<Swimlane>,
        /// The name of the lane for all other issues.
        rest: String,
    },
    Assignee {
        unassigned_first: bool,
    },
    /// Subtasks are with the issue that they belong to.
    Story,
    Epic,
    Project,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Swimlane {
    pub id: String,
    pub name: String,
    pub issue_ids: Vec<String>,
}

/// Every status with this name and category counts as the same one.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct KnownStatus {
    pub name: String,
    pub category: StatusCategory,
    /// Where it stands in the workflow. Differs from the category for a backlog that Jira counts as
    /// in progress.
    pub stage: StatusCategory,
    pub ids: Vec<String>,
}
