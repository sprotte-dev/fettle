//! What the user can choose from: projects, boards, priorities and labels.

use std::time::Duration;

use serde::{Deserialize, de::DeserializeOwned};

use super::{JiraClient, JiraError, raw::RawStatus, unless_refused};
use crate::{
    issue::{Priority, Project, Status},
    list::{BoardKind, Column, Swimlane, Swimlanes},
};

/// The cards of the board and all other lists wait for them.
const SWIMLANES_TIMEOUT: Duration = Duration::from_secs(10);
/// Most of these lists do not allow larger pages.
pub(super) const PAGE_SIZE: usize = 50;

/// A board as Jira lists it.
pub(crate) struct BoardEntry {
    pub id: String,
    pub name: String,
    /// `None` when it belongs to a person.
    pub project_id: Option<String>,
    pub kind: BoardKind,
}

/// How a board turns issues into columns.
pub(crate) struct BoardSetup {
    pub columns: Vec<Column>,
    /// The ID of the saved filter that finds its issues.
    pub filter: String,
    /// What a Kanban board adds to the filter.
    pub sub_query: Option<String>,
}

pub(crate) struct SprintEntry {
    pub id: String,
    pub name: String,
}

impl JiraClient {
    pub(crate) async fn projects(&self) -> Result<Vec<Project>, JiraError> {
        self.pages("/rest/api/3/project/search", &[], PAGE_SIZE)
            .await
    }

    /// Every priority of the site, the highest first.
    pub(crate) async fn priorities(&self) -> Result<Vec<Priority>, JiraError> {
        self.pages("/rest/api/3/priority/search", &[], PAGE_SIZE)
            .await
    }

    /// Every label of the site.
    pub(crate) async fn labels(&self) -> Result<Vec<String>, JiraError> {
        self.pages("/rest/api/3/label", &[], 1000).await
    }

    /// Every status that an issue of the project can have, by ID.
    pub(crate) async fn project_statuses(
        &self,
        project_id: &str,
    ) -> Result<Vec<Status>, JiraError> {
        let request = self.get(&format!("/rest/api/3/project/{project_id}/statuses"));
        let types: Vec<RawTypeStatuses> = self.send(request).await?;
        // Each type of issue has its own, so most of them come several times and in any order.
        let statuses = types.into_iter().flat_map(|kind| kind.statuses);
        let mut statuses: Vec<Status> = statuses.map(Status::from).collect();
        statuses.sort_by(|a, b| a.id.cmp(&b.id));
        statuses.dedup_by(|a, b| a.id == b.id);
        Ok(statuses)
    }

    /// The boards that show issues of this project.
    pub(crate) async fn boards(&self, project_id: &str) -> Result<Vec<BoardEntry>, JiraError> {
        let raw = self.raw_boards(project_id).await?;
        let mut boards = Vec::new();
        for board in raw {
            let id = board.id.to_string();
            let kind = match board.kind.as_str() {
                "scrum" => BoardKind::Scrum,
                "kanban" => BoardKind::Kanban,
                // Boards of team-managed projects do not say what they are.
                _ => match unless_refused(self.active_sprints_of(&id).await)? {
                    Some(_) => BoardKind::Scrum,
                    None => BoardKind::Kanban,
                },
            };
            let project_id = board.location.and_then(|location| location.project_id);
            boards.push(BoardEntry {
                id,
                name: board.name,
                project_id: project_id.map(|id| id.to_string()),
                kind,
            });
        }
        Ok(boards)
    }

    async fn raw_boards(&self, project_id: &str) -> Result<Vec<RawBoard>, JiraError> {
        self.pages(
            "/rest/agile/1.0/board",
            &[("projectKeyOrId", project_id)],
            PAGE_SIZE,
        )
        .await
    }

    /// The IDs of all boards of a project that can have sprints.
    pub(super) async fn scrum_boards(&self, project_id: &str) -> Result<Vec<String>, JiraError> {
        let boards = self.raw_boards(project_id).await?.into_iter();
        let boards = boards.filter(|board| board.kind != "kanban");
        Ok(boards.map(|board| board.id.to_string()).collect())
    }

    pub(crate) async fn board_setup(&self, id: &str) -> Result<BoardSetup, JiraError> {
        let request = self.get(&format!("/rest/agile/1.0/board/{id}/configuration"));
        let raw: RawSetup = self.send(request).await?;
        let column = |column: RawColumn| Column {
            name: column.name,
            status_ids: column
                .statuses
                .into_iter()
                .map(|status| status.id)
                .collect(),
        };
        Ok(BoardSetup {
            columns: raw.column_config.columns.into_iter().map(column).collect(),
            filter: raw.filter.id,
            sub_query: raw
                .sub_query
                .map(|sub_query| sub_query.query)
                .filter(|query| !query.trim().is_empty()),
        })
    }

    /// How the board is divided into swimlanes. The documented API leaves this out, so this asks for
    /// what the page of the board in Jira shows.
    pub(crate) async fn swimlanes(&self, board_id: &str) -> Result<Option<Swimlanes>, JiraError> {
        let request = self
            .get("/rest/greenhopper/1.0/xboard/work/allData.json")
            .query(&[("rapidViewId", board_id)])
            .timeout(SWIMLANES_TIMEOUT);
        let page: RawBoardPage = match unless_refused(self.send(request).await) {
            Ok(Some(page)) => page,
            // Jira can change or remove this at any time. It says nothing about the login either,
            // and the board also works without swimlanes.
            Ok(None)
            | Err(
                JiraError::LoginRejected
                | JiraError::SiteNotFound(_)
                | JiraError::UnexpectedResponse(_),
            ) => return Ok(None),
            Err(error) => return Err(error),
        };
        let RawSwimlanes {
            swimlane_strategy,
            custom_swimlanes_data,
        } = page.swimlanes_data;
        Ok(match swimlane_strategy.as_str() {
            "custom" => custom_swimlanes_data.map(|RawQueryLanes { mut swimlanes }| {
                swimlanes.sort_by_key(|lane| lane.position);
                let (rest, lanes): (Vec<_>, Vec<_>) = swimlanes
                    .into_iter()
                    .partition(|lane| lane.default_swimlane);
                let lane = |lane: RawSwimlane| Swimlane {
                    id: lane.id.to_string(),
                    name: lane.name,
                    issue_ids: lane.issue_ids.iter().map(u64::to_string).collect(),
                };
                let rest = rest.into_iter().next().map(|lane| lane.name);
                Swimlanes::Queries {
                    lanes: lanes.into_iter().map(lane).collect(),
                    rest: rest.unwrap_or_else(|| "Everything Else".into()),
                }
            }),
            "assignee" => Some(Swimlanes::Assignee {
                unassigned_first: false,
            }),
            "assigneeUnassignedFirst" => Some(Swimlanes::Assignee {
                unassigned_first: true,
            }),
            "parentChild" | "issuechildren" => Some(Swimlanes::Story),
            "epic" | "issueparent" => Some(Swimlanes::Epic),
            "project" => Some(Swimlanes::Project),
            // "none", and what Fettle does not know.
            _ => None,
        })
    }

    /// The running sprints of a board. Jira refuses this for boards without sprints.
    pub(crate) async fn active_sprints_of(
        &self,
        board_id: &str,
    ) -> Result<Vec<SprintEntry>, JiraError> {
        self.sprints_of(board_id, "active").await
    }

    pub(super) async fn sprints_of(
        &self,
        board_id: &str,
        states: &str,
    ) -> Result<Vec<SprintEntry>, JiraError> {
        let raw: Vec<RawSprint> = self
            .pages(
                &format!("/rest/agile/1.0/board/{board_id}/sprint"),
                &[("state", states)],
                PAGE_SIZE,
            )
            .await?;
        let sprint = |raw: RawSprint| SprintEntry {
            id: raw.id.to_string(),
            name: raw.name,
        };
        Ok(raw.into_iter().map(sprint).collect())
    }

    pub(super) async fn pages<T: DeserializeOwned>(
        &self,
        path: &str,
        query: &[(&str, &str)],
        page_size: usize,
    ) -> Result<Vec<T>, JiraError> {
        let mut values = Vec::new();
        loop {
            let request = self
                .get(path)
                .query(&[("startAt", values.len()), ("maxResults", page_size)])
                .query(query);
            let page: Page<T> = self.send(request).await?;
            let is_empty = page.values.is_empty();
            values.extend(page.values);
            if page.is_last || is_empty {
                return Ok(values);
            }
        }
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Page<T> {
    values: Vec<T>,
    #[serde(default)]
    is_last: bool,
}

#[derive(Deserialize)]
struct RawTypeStatuses {
    statuses: Vec<RawStatus>,
}

#[derive(Deserialize)]
struct RawBoard {
    id: u64,
    name: String,
    #[serde(rename = "type")]
    kind: String,
    location: Option<RawLocation>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct RawLocation {
    project_id: Option<u64>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct RawSetup {
    filter: super::RawId,
    sub_query: Option<RawSubQuery>,
    column_config: RawColumns,
}

#[derive(Deserialize)]
struct RawSubQuery {
    #[serde(default)]
    query: String,
}

#[derive(Deserialize)]
struct RawColumns {
    columns: Vec<RawColumn>,
}

#[derive(Deserialize)]
struct RawColumn {
    name: String,
    #[serde(default)]
    statuses: Vec<super::RawId>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct RawBoardPage {
    swimlanes_data: RawSwimlanes,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct RawSwimlanes {
    swimlane_strategy: String,
    /// Only for lanes with queries.
    custom_swimlanes_data: Option<RawQueryLanes>,
}

#[derive(Deserialize)]
struct RawQueryLanes {
    swimlanes: Vec<RawSwimlane>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct RawSwimlane {
    id: u64,
    name: String,
    issue_ids: Vec<u64>,
    default_swimlane: bool,
    position: usize,
}

#[derive(Deserialize)]
struct RawSprint {
    id: u64,
    name: String,
}
