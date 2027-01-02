//! Lists of issues, and what the user can choose from.

use std::collections::{BTreeSet, HashMap};

use jiff::{SignedDuration, Timestamp};
use rusqlite::{Connection, OptionalExtension, Row, params};

use super::{
    Changed, Store, StoreError, choice, issues::read_issues, json, queue, read_ids, read_json,
    releases::moved_by, save_choices, save_setting, statuses::by_name, sync_state,
};
use crate::{
    change::{Draft, DraftField},
    issue::{Priority, Project, Status},
    list::{Board, BoardKind, Column, IssueList, ListId, ListState, ProjectChoice, Release},
};

/// How long the issues of a release stay after it was last on the screen.
const RELEASES_KEPT: SignedDuration = SignedDuration::from_hours(30 * 24);
/// The same for a query that the user has not saved.
const QUERIES_KEPT: SignedDuration = SignedDuration::from_hours(7 * 24);
/// How many of these Fettle keeps. Each can have thousands of issues.
const MOST_QUERIES: usize = 10;
/// How many opened issues Fettle keeps.
const MOST_RECENT: usize = 50;
/// The issues in open tabs, among the settings.
const IN_TABS: &str = "issuesInTabs";
/// The setting with the issues that the user has selected and changed.
pub(super) const SELECTED: &str = "selectedIssues";

/// The JQL of every query that the user has saved.
const SAVED_QUERIES: &str = "SELECT view ->> '$.list.id' FROM views
     WHERE account = ?1 AND view ->> '$.list.kind' = 'query'";

impl Store {
    /// The issues of a list with the user's changes. Boards, filters and queries keep the order of
    /// Jira, and the others start with the issue that was opened or updated last.
    pub fn list(&self, id: &ListId) -> Result<IssueList, StoreError> {
        let snapshot = self.db.unchecked_transaction()?;
        let Some(state) = sync_state(&snapshot)? else {
            return Ok(IssueList {
                issues: Vec::new(),
                state: ListState::default(),
            });
        };
        let (list_id, list_state) = find_list(&snapshot, id)?.unzip();
        let unsent = queue::unsent(&snapshot, &state.account)?;
        // An issue can join the user's list or a release before Jira knows about it.
        let (added, removed): (Vec<&str>, Vec<&str>) = match id {
            ListId::Mine => {
                let changed = unsent.iter().map(|change| change.issue_id.as_str());
                (changed.collect(), Vec::new())
            }
            ListId::Release(id) => moved_by(&unsent, id),
            _ => Default::default(),
        };
        let order = if has_order(id) {
            "position"
        } else {
            "updated_ms DESC, issues.id"
        };
        let mut issues = read_issues(
            &snapshot,
            &unsent,
            &state.user,
            &format!(
                "FROM issues LEFT JOIN list_issues ON issue_id = issues.id AND list_id = ?1
                 WHERE issues.id IN (SELECT issue_id FROM list_issues WHERE list_id = ?1
 UNION ALL SELECT value FROM json_each(?2))
                    AND issues.id NOT IN (SELECT value FROM json_each(?3))
                 ORDER BY {order}"
            ),
            params![list_id, json(&added), json(&removed)],
        )?;
        if *id == ListId::Mine {
            issues.retain(|issue| issue.is_mine);
        }
        Ok(IssueList {
            issues,
            state: list_state.unwrap_or_default(),
        })
    }

    /// Replaces the issues of a list. `issue_ids` has to be complete, because issues that are in
    /// no list any more are removed.
    pub fn save_list(&mut self, id: &ListId, issue_ids: &[String]) -> Result<Changed, StoreError> {
        let transaction = self.write()?;
        let is_changed = set_list(&transaction, id, issue_ids)?;
        let account = account(&transaction)?;
        let mut changed = Changed::default();
        if let ListId::Query(_) = id {
            // It can be one too many.
            changed.lists = remove_unused_queries(&transaction, &account)?;
        }
        changed.issues = remove_unused_issues(&transaction, &account)?;
        if is_changed {
            changed.lists.insert(id.clone());
        }
        transaction.commit()?;
        Ok(changed)
    }

    pub fn save_list_state(&self, id: &ListId, state: &ListState) -> Result<Changed, StoreError> {
        let mut changed = Changed::default();
        if set_list_state(&self.db, id, state)? {
            changed.lists.insert(id.clone());
        }
        Ok(changed)
    }

    /// The state of every list, without its issues.
    pub fn list_states(&self) -> Result<Vec<(ListId, ListState)>, StoreError> {
        let mut query = self.db.prepare("SELECT name, state FROM lists")?;
        let states = query
            .query_map([], |row| {
                Ok((read_json(row, "name")?, read_json(row, "state")?))
            })?
            .collect::<Result<_, _>>()?;
        Ok(states)
    }

    pub(crate) fn list_state(&self, id: &ListId) -> Result<ListState, StoreError> {
        let list = find_list(&self.db, id)?;
        Ok(list.map(|(_, state)| state).unwrap_or_default())
    }

    /// The IDs of a list, including issues that are not loaded yet.
    pub(crate) fn list_ids(&self, id: &ListId) -> Result<Vec<String>, StoreError> {
        list_ids(&self.db, id)
    }

    /// The lists that Fettle keeps up to date besides those of the user: the chosen projects, and
    /// their releases, their boards once they have been opened, the chosen filters and the saved
    /// queries. The issues of a release or another query only load while it is on the screen.
    pub(crate) fn other_lists(&self) -> Result<Vec<ListId>, StoreError> {
        let projects = self
            .projects()?
            .into_iter()
            .filter(|choice| choice.is_chosen);
        let mut lists = vec![ListId::Recent];
        for choice in projects {
            lists.push(ListId::Project(choice.project.id.clone()));
            lists.push(ListId::Releases(choice.project.id));
            let opened = choice
                .boards
                .into_iter()
                .filter(|board| board.columns.is_some());
            lists.extend(opened.map(|board| ListId::Board(board.id)));
        }
        let filters = self.filters()?.into_iter();
        lists.extend(
            filters
                .filter(|filter| filter.is_chosen)
                .map(|filter| ListId::Filter(filter.id)),
        );
        let queries: BTreeSet<String> = read_ids(&self.db, SAVED_QUERIES, [account(&self.db)?])?;
        lists.extend(queries.into_iter().map(ListId::Query));
        Ok(lists)
    }

    /// The user's issues with a status change whose form is not known yet.
    pub(crate) fn mine_with_unknown_forms(&self) -> Result<Vec<String>, StoreError> {
        read_ids(
            &self.db,
            "SELECT issue_id FROM issue_details, json_each(transitions)
             WHERE (value ->> 'hasUnknownForm'
                -- An older version has not saved what is missing.
                OR value ->> 'needsInput'
                    AND coalesce(json_array_length(value, '$.fields'), 0) = 0)
             AND issue_id IN (
                SELECT issue_id FROM list_issues JOIN lists ON lists.id = list_id WHERE name = ?1
             ) GROUP BY issue_id",
            [json(&ListId::Mine)],
        )
    }

    /// Notes that the user has opened an issue. The last ones stay saved, even when they leave every
    /// other list.
    pub fn keep_issue(&mut self, issue_id: &str) -> Result<Changed, StoreError> {
        let transaction = self.write()?;
        let changed = keep(&transaction, issue_id)?;
        transaction.commit()?;
        Ok(changed)
    }

    /// Notes which issues are open in tabs. They stay among the opened ones, however many others
    /// follow.
    pub fn save_issues_in_tabs(
        &mut self,
        account: &str,
        ids: &[String],
    ) -> Result<Changed, StoreError> {
        let transaction = self.write()?;
        save_setting(&transaction, account, IN_TABS, &ids)?;
        let mut changed = Changed::default();
        if sync_state(&transaction)?.is_some_and(|state| state.account == account) {
            let mut opened = list_ids(&transaction, &ListId::Recent)?;
            // The user can leave a tab before its issue counts as opened.
            let new: Vec<_> = ids
                .iter()
                .filter(|id| !opened.contains(id))
                .cloned()
                .collect();
            if !new.is_empty() {
                opened.extend(new);
                set_list(&transaction, &ListId::Recent, &opened)?;
                changed = Changed::list(&ListId::Recent);
            }
        }
        transaction.commit()?;
        Ok(changed)
    }

    /// Removes issues from the opened ones, because Jira does not have them any more.
    pub(crate) fn forget_opened(&mut self, issue_ids: &[&String]) -> Result<Changed, StoreError> {
        let transaction = self.write()?;
        transaction.execute(
            "DELETE FROM list_issues
             WHERE list_id = (SELECT id FROM lists WHERE name = ?1)
               AND issue_id IN (SELECT value FROM json_each(?2))",
            [json(&ListId::Recent), json(&issue_ids)],
        )?;
        let mut changed = Changed::list(&ListId::Recent);
        changed.issues = remove_unused_issues(&transaction, &account(&transaction)?)?;
        transaction.commit()?;
        Ok(changed)
    }

    /// Issues that the user has changes or drafts for, but that are not saved.
    pub(crate) fn missing_issue_ids(&self, account: &str) -> Result<Vec<String>, StoreError> {
        read_ids(
            &self.db,
            "SELECT issue_id FROM changes WHERE account = ?1
             UNION SELECT issue_id FROM drafts WHERE account = ?1
             EXCEPT SELECT id FROM issues WHERE EXISTS (SELECT 1 FROM sync WHERE account = ?1)",
            [account],
        )
    }

    /// All projects of the site with their boards and releases, by name.
    pub fn projects(&self) -> Result<Vec<ProjectChoice>, StoreError> {
        let Some(state) = self.sync_state()? else {
            return Ok(Vec::new());
        };
        let mut boards = self.db.prepare("SELECT * FROM boards ORDER BY name")?;
        let boards: Vec<Board> = boards
            .query_map([], read_board)?
            .collect::<Result<_, _>>()?;
        let mut releases = HashMap::<_, Vec<Release>>::new();
        let mut query = self
            .db
            .prepare("SELECT release FROM releases ORDER BY position")?;
        for release in query.query_map([], |row| read_json::<Release>(row, "release"))? {
            let release = release?;
            let project_id = release.project_id.clone();
            releases.entry(project_id).or_default().push(release);
        }
        let mut projects = self
            .db
            .prepare("SELECT * FROM projects WHERE account = ?1 ORDER BY name COLLATE NOCASE")?;
        let projects = projects
            .query_map([&state.account], |row| {
                let id: String = row.get("id")?;
                Ok(ProjectChoice {
                    releases: releases.remove(&id).unwrap_or_default(),
                    boards: boards
                        .iter()
                        .filter(|board| board.project_id == id)
                        .cloned()
                        .collect(),
                    project: Project {
                        id,
                        key: row.get("key")?,
                        name: row.get("name")?,
                    },
                    is_chosen: row.get("is_chosen")?,
                })
            })?
            .collect::<Result<_, _>>()?;
        Ok(projects)
    }

    /// Adds a project to Fettle, or removes it with everything only it needs.
    pub fn choose_project(&mut self, id: &str, is_chosen: bool) -> Result<Changed, StoreError> {
        let transaction = self.write()?;
        let account = account(&transaction)?;
        transaction.execute(
            "UPDATE projects SET is_chosen = ?3 WHERE account = ?1 AND id = ?2",
            params![account, id, is_chosen],
        )?;
        let mut changed = remove_unused_lists(&transaction, &account)?;
        changed.projects = true;
        transaction.commit()?;
        Ok(changed)
    }

    /// Replaces the projects of the site. The user's choice stays.
    pub fn save_projects(&mut self, projects: &[Project]) -> Result<Changed, StoreError> {
        let before = self.projects()?;
        let transaction = self.write()?;
        let account = account(&transaction)?;
        let ids: Vec<&str> = projects.iter().map(|project| project.id.as_str()).collect();
        transaction.execute(
            "DELETE FROM projects
             WHERE account = ?1 AND id NOT IN (SELECT value FROM json_each(?2))",
            [&account, &json(&ids)],
        )?;
        for project in projects {
            transaction.execute(
                "INSERT INTO projects (account, id, key, name) VALUES (?1, ?2, ?3, ?4)
                 ON CONFLICT DO UPDATE SET key = excluded.key, name = excluded.name",
                [&account, &project.id, &project.key, &project.name],
            )?;
        }
        let mut changed = remove_unused_lists(&transaction, &account)?;
        transaction.commit()?;
        changed.projects = self.projects()? != before;
        Ok(changed)
    }

    /// Replaces the boards of a project. What is known about their columns stays.
    pub(crate) fn save_boards(
        &mut self,
        project_id: &str,
        boards: &[Board],
    ) -> Result<Changed, StoreError> {
        let before = self.projects()?;
        let transaction = self.write()?;
        let ids: Vec<&str> = boards.iter().map(|board| board.id.as_str()).collect();
        transaction.execute(
            "DELETE FROM boards
             WHERE project_id = ?1 AND id NOT IN (SELECT value FROM json_each(?2))",
            [project_id, &json(&ids)],
        )?;
        for board in boards {
            transaction.execute(
                "INSERT INTO boards (id, name, project_id, kind, sprints)
                 VALUES (?1, ?2, ?3, ?4, '[]')
                 ON CONFLICT DO UPDATE SET
                    name = excluded.name,
                    project_id = excluded.project_id,
                    kind = excluded.kind",
                [
                    &board.id,
                    &board.name,
                    &board.project_id,
                    &json(&board.kind),
                ],
            )?;
        }
        let account = account(&transaction)?;
        let mut changed = remove_unused_lists(&transaction, &account)?;
        transaction.commit()?;
        changed.projects = self.projects()? != before;
        Ok(changed)
    }

    pub fn board(&self, id: &str) -> Result<Option<Board>, StoreError> {
        let board = self
            .db
            .query_row("SELECT * FROM boards WHERE id = ?1", [id], read_board)
            .optional()?;
        Ok(board)
    }

    pub fn save_board(&self, board: &Board) -> Result<Changed, StoreError> {
        if self.board(&board.id)?.as_ref() == Some(board) {
            return Ok(Changed::default());
        }
        self.db.execute(
            "INSERT OR REPLACE INTO boards (id, name, project_id, kind, columns, sprints, swimlanes)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
            params![
                board.id,
                board.name,
                board.project_id,
                json(&board.kind),
                board.columns.as_ref().map(json),
                json(&board.sprints),
                board.swimlanes.as_ref().map(json),
            ],
        )?;
        Ok(Changed::list(&ListId::Board(board.id.clone())))
    }

    /// A chosen project as a board, whether or not it has one in Jira. Every status is a column.
    pub fn project_board(&self, id: &str) -> Result<Option<Board>, StoreError> {
        let Some(state) = self.sync_state()? else {
            return Ok(None);
        };
        let project = self
            .db
            .query_row(
                "SELECT name, statuses FROM projects WHERE account = ?1 AND id = ?2 AND is_chosen",
                [&state.account, id],
                |row| Ok((row.get("name")?, read_json(row, "statuses")?)),
            )
            .optional()?;
        let Some((name, statuses)): Option<(String, Option<Vec<Status>>)> = project else {
            return Ok(None);
        };
        // Every issue needs a column, also while the statuses are missing or outdated. One with an
        // unsent status needs both, because the user can take the change back.
        let list = json(&ListId::Project(id.to_owned()));
        let used: Vec<Status> = self
            .db
            .prepare(
                "WITH ids AS (
                    SELECT issue_id FROM list_issues JOIN lists ON lists.id = list_id WHERE name = ?1
                 )
                 SELECT status FROM issues WHERE id IN ids
                 UNION
                 SELECT edit -> 'value' FROM changes
                 WHERE rejection IS NULL AND account = ?2 AND edit ->> 'field' = 'status'
                    AND issue_id IN ids",
            )?
            .query_map([&list, &state.account], |row| read_json(row, "status"))?
            .collect::<Result<_, _>>()?;
        let is_loaded = statuses.is_some() || !used.is_empty();
        let statuses = statuses.unwrap_or_default().into_iter().chain(used);
        Ok(Some(Board {
            id: id.to_owned(),
            name,
            project_id: id.to_owned(),
            kind: BoardKind::Kanban,
            columns: is_loaded.then(|| status_columns(statuses)),
            sprints: Vec::new(),
            swimlanes: None,
        }))
    }

    pub(crate) fn knows_statuses(&self, project_id: &str) -> Result<bool, StoreError> {
        let is_known = self
            .db
            .prepare(
                "SELECT 1 FROM projects
                 WHERE account = ?1 AND id = ?2 AND statuses IS NOT NULL",
            )?
            .exists([&account(&self.db)?, project_id])?;
        Ok(is_known)
    }

    /// Replaces the statuses that the issues of a project can have.
    pub fn save_statuses(
        &self,
        project_id: &str,
        statuses: &[Status],
    ) -> Result<Changed, StoreError> {
        let changed = self.db.execute(
            "UPDATE projects SET statuses = ?3
             WHERE account = ?1 AND id = ?2 AND statuses IS NOT ?3",
            [&account(&self.db)?, project_id, &json(&statuses)],
        )?;
        Ok(match changed {
            0 => Changed::default(),
            _ => Changed::list(&ListId::Project(project_id.to_owned())),
        })
    }

    /// Every priority of the site, the highest first.
    pub fn priorities(&self) -> Result<Vec<Priority>, StoreError> {
        Ok(choice(&self.db, "priorities")?.unwrap_or_default())
    }

    pub fn save_priorities(&self, priorities: &[Priority]) -> Result<(), StoreError> {
        save_choices(&self.db, "priorities", &priorities)
    }

    /// Every label of the site.
    pub fn labels(&self) -> Result<Vec<String>, StoreError> {
        Ok(choice(&self.db, "labels")?.unwrap_or_default())
    }

    pub fn save_labels(&self, labels: &[String]) -> Result<(), StoreError> {
        save_choices(&self.db, "labels", &labels)
    }

    pub fn draft(&self, issue_id: &str, field: DraftField) -> Result<Option<Draft>, StoreError> {
        let Some(state) = self.sync_state()? else {
            return Ok(None);
        };
        self.draft_of(&state.account, issue_id, &field)
    }

    pub fn draft_of(
        &self,
        account: &str,
        issue_id: &str,
        field: &DraftField,
    ) -> Result<Option<Draft>, StoreError> {
        let draft = self
            .db
            .query_row(
                "SELECT draft FROM drafts WHERE account = ?1 AND issue_id = ?2 AND field = ?3",
                [account, issue_id, &json(field)],
                |row| read_json(row, "draft"),
            )
            .optional()?;
        Ok(draft)
    }

    /// The fields of the issue with an unfinished text, whether or not the issue still has them.
    pub fn unfinished_fields(
        &self,
        account: &str,
        issue_id: &str,
    ) -> Result<Vec<DraftField>, StoreError> {
        let fields = self
            .db
            .prepare("SELECT field FROM drafts WHERE account = ?1 AND issue_id = ?2")?
            .query_map([account, issue_id], |row| read_json(row, "field"))?
            .collect::<Result<_, _>>()?;
        Ok(fields)
    }

    /// Saves an unfinished text. `None` removes it.
    pub fn save_draft(
        &self,
        issue_id: &str,
        field: DraftField,
        draft: Option<&Draft>,
    ) -> Result<(), StoreError> {
        self.save_draft_of(&account(&self.db)?, issue_id, &field, draft)
    }

    /// Like `save_draft`, for the account that the text was written with. The user can have
    /// switched to another one since then.
    pub fn save_draft_of(
        &self,
        account: &str,
        issue_id: &str,
        field: &DraftField,
        draft: Option<&Draft>,
    ) -> Result<(), StoreError> {
        match draft {
            Some(draft) => self.db.execute(
                "INSERT OR REPLACE INTO drafts (account, issue_id, field, draft)
                 VALUES (?1, ?2, ?3, ?4)",
                [account, issue_id, &json(field), &json(draft)],
            )?,
            None => self.db.execute(
                "DELETE FROM drafts WHERE account = ?1 AND issue_id = ?2 AND field = ?3",
                [account, issue_id, &json(field)],
            )?,
        };
        Ok(())
    }
}

/// One column per status, from open to done. Those of a team-managed project can have the name of
/// another one, and share its column then.
fn status_columns(statuses: impl Iterator<Item = Status>) -> Vec<Column> {
    let columns = by_name(statuses).into_iter().map(|status| Column {
        name: status.name,
        status_ids: status.ids,
    });
    columns.collect()
}

pub(super) fn account(db: &Connection) -> Result<String, StoreError> {
    let state = sync_state(db)?.ok_or(StoreError::NoAccount)?;
    Ok(state.account)
}

pub(super) fn find_list(
    db: &Connection,
    id: &ListId,
) -> Result<Option<(i64, ListState)>, StoreError> {
    let list = db
        .query_row(
            "SELECT id, state FROM lists WHERE name = ?1",
            [json(id)],
            |row| Ok((row.get("id")?, read_json(row, "state")?)),
        )
        .optional()?;
    Ok(list)
}

fn add_list(db: &Connection, id: &ListId) -> Result<i64, StoreError> {
    if let Some((list, _)) = find_list(db, id)? {
        return Ok(list);
    }
    db.execute(
        "INSERT INTO lists (name, state) VALUES (?1, ?2)",
        [json(id), json(&ListState::default())],
    )?;
    Ok(db.last_insert_rowid())
}

/// Returns whether the window shows anything different now. What only the sync needs does not count.
pub(super) fn set_list_state(
    db: &Connection,
    id: &ListId,
    state: &ListState,
) -> Result<bool, StoreError> {
    let is_same = find_list(db, id)?.is_some_and(|(_, previous)| {
        previous.synced.is_some() == state.synced.is_some()
            && ListState {
                synced: state.synced,
                fully_synced: state.fully_synced,
                touched: state.touched,
                outdated: state.outdated.clone(),
                ..previous
            } == *state
    });
    db.execute(
        "INSERT INTO lists (name, state) VALUES (?1, ?2)
         ON CONFLICT(name) DO UPDATE SET state = excluded.state",
        [json(id), json(state)],
    )?;
    Ok(!is_same)
}

pub(super) fn add_to_list(
    db: &Connection,
    id: &ListId,
    issue_id: &str,
) -> Result<bool, StoreError> {
    let inserted = db.execute(
        "INSERT OR IGNORE INTO list_issues (list_id, issue_id, position) VALUES (?1, ?2, 0)",
        params![add_list(db, id)?, issue_id],
    )?;
    Ok(inserted > 0)
}

pub(super) fn remove_from_list(
    db: &Connection,
    id: &ListId,
    issue_id: &str,
) -> Result<(), StoreError> {
    db.execute(
        "DELETE FROM list_issues
         WHERE list_id = (SELECT id FROM lists WHERE name = ?1) AND issue_id = ?2",
        [&json(id), issue_id],
    )?;
    Ok(())
}

/// Returns whether issues were added, moved or removed.
pub(super) fn set_list(
    db: &Connection,
    id: &ListId,
    issue_ids: &[String],
) -> Result<bool, StoreError> {
    let list = add_list(db, id)?;
    let ids = json(&issue_ids);
    let removed = db.execute(
        "DELETE FROM list_issues
         WHERE list_id = ?1 AND issue_id NOT IN (SELECT value FROM json_each(?2))",
        params![list, ids],
    )?;
    let saved = db.execute(
        "INSERT INTO list_issues (list_id, issue_id, position)
         SELECT ?1, value, iif(?3, key, 0) FROM json_each(?2) WHERE true
         ON CONFLICT DO UPDATE SET position = excluded.position
         WHERE position != excluded.position",
        params![list, ids, has_order(id)],
    )?;
    Ok(removed + saved > 0)
}

fn list_ids(db: &Connection, id: &ListId) -> Result<Vec<String>, StoreError> {
    read_ids(
        db,
        "SELECT issue_id FROM list_issues JOIN lists ON lists.id = list_id
         WHERE name = ?1 ORDER BY position",
        [json(id)],
    )
}

/// Puts the issue at the top of those that the user has opened. Reports only a new issue, because
/// the list must not change its order while the user goes through it.
pub(super) fn keep(db: &Connection, issue_id: &str) -> Result<Changed, StoreError> {
    let mut ids = list_ids(db, &ListId::Recent)?;
    let is_new = !ids.iter().any(|id| id == issue_id);
    ids.retain(|id| id != issue_id);
    ids.insert(0, issue_id.to_owned());
    if ids.len() > MOST_RECENT {
        let in_tabs: BTreeSet<String> = read_ids(
            db,
            "SELECT id.value FROM settings JOIN sync USING (account), json_each(settings.value) id
             WHERE name = ?1",
            [IN_TABS],
        )?;
        let older = ids.split_off(MOST_RECENT);
        ids.extend(older.into_iter().filter(|id| in_tabs.contains(id)));
    }
    set_list(db, &ListId::Recent, &ids)?;
    Ok(if is_new {
        Changed::list(&ListId::Recent)
    } else {
        Changed::default()
    })
}

/// Removes the issues that no list, change or draft of the user needs any more. Returns their IDs.
pub(super) fn remove_unused_issues(
    db: &Connection,
    account: &str,
) -> Result<BTreeSet<String>, StoreError> {
    read_ids(
        db,
        "DELETE FROM issues
         WHERE id NOT IN (SELECT issue_id FROM list_issues)
           AND id NOT IN (SELECT issue_id FROM changes WHERE account = ?1)
           AND id NOT IN (SELECT issue_id FROM drafts WHERE account = ?1)
           AND id NOT IN (SELECT value FROM json_each(
                (SELECT value FROM settings WHERE account = ?1 AND name = ?2)))
         RETURNING id",
        [account, SELECTED],
    )
}

/// Removes the lists of projects and filters that are not chosen any more, with their boards,
/// releases and issues, and of releases and unsaved queries that nobody has looked at for a while.
pub(super) fn remove_unused_lists(db: &Connection, account: &str) -> Result<Changed, StoreError> {
    db.execute(
        "DELETE FROM boards WHERE project_id NOT IN (
            SELECT id FROM projects WHERE account = ?1 AND is_chosen
         )",
        [account],
    )?;
    db.execute(
        "DELETE FROM releases WHERE project_id NOT IN (
            SELECT id FROM projects WHERE account = ?1 AND is_chosen
         )",
        [account],
    )?;
    let mut query = db.prepare(
        "DELETE FROM lists
         WHERE name ->> 'kind' IN ('project', 'releases') AND name ->> 'id' NOT IN (
                SELECT id FROM projects WHERE account = ?1 AND is_chosen
            )
            OR name ->> 'kind' = 'board' AND name ->> 'id' NOT IN (SELECT id FROM boards)
            OR name ->> 'kind' = 'release' AND (
                name ->> 'id' NOT IN (SELECT id FROM releases) OR coalesce(state ->> 'synced', state ->> 'touched') < ?2
            )
            OR name ->> 'kind' = 'filter' AND name ->> 'id' NOT IN (
                SELECT id FROM filters WHERE account = ?1 AND is_chosen
            )
         RETURNING name",
    )?;
    let mut lists: BTreeSet<ListId> = query
        .query_map(
            [account, &(Timestamp::now() - RELEASES_KEPT).to_string()],
            |row| read_json(row, "name"),
        )?
        .collect::<Result<_, _>>()?;
    lists.extend(remove_unused_queries(db, account)?);
    Ok(Changed {
        issues: remove_unused_issues(db, account)?,
        lists,
        ..Default::default()
    })
}

/// Removes the queries that the user has neither saved nor looked at for a while, and all but the
/// latest ones. One that Fettle has only loaded in the background has no `touched`. Their issues stay
/// until `remove_unused_issues`.
pub(super) fn remove_unused_queries(
    db: &Connection,
    account: &str,
) -> Result<BTreeSet<ListId>, StoreError> {
    let mut query = db.prepare(&format!(
        "WITH unsaved AS (
            SELECT name, state ->> 'touched' AS touched, state ->> 'synced' AS synced
            FROM lists
            WHERE name ->> 'kind' = 'query' AND name ->> 'id' NOT IN ({SAVED_QUERIES})
         )
         DELETE FROM lists
         WHERE name IN (SELECT name FROM unsaved WHERE coalesce(touched, synced) < ?2)
            OR name IN (
                SELECT name FROM unsaved ORDER BY touched DESC LIMIT -1 OFFSET {MOST_QUERIES}
            )
         RETURNING name",
    ))?;
    let oldest = (Timestamp::now() - QUERIES_KEPT).to_string();
    let removed = query
        .query_map([account, &oldest], |row| read_json(row, "name"))?
        .collect::<Result<_, _>>()?;
    Ok(removed)
}

/// Whether the list has an order of its own. The others sort by time.
fn has_order(id: &ListId) -> bool {
    matches!(
        id,
        ListId::Board(_) | ListId::Filter(_) | ListId::Query(_) | ListId::Recent
    )
}

fn read_board(row: &Row) -> rusqlite::Result<Board> {
    Ok(Board {
        id: row.get("id")?,
        name: row.get("name")?,
        project_id: row.get("project_id")?,
        kind: read_json(row, "kind")?,
        columns: read_json(row, "columns")?,
        sprints: read_json(row, "sprints")?,
        swimlanes: read_json(row, "swimlanes")?,
    })
}
