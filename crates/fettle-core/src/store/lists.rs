//! Lists of issues, and what the user can choose from.

use std::{collections::BTreeSet, iter};

use rusqlite::{Connection, OptionalExtension, Row, params};
use serde::{Serialize, de::DeserializeOwned};

use super::{Changed, Store, StoreError, issues::read_issues, json, queue, read_json, sync_state};
use crate::{
    change::{Draft, DraftField},
    issue::{Priority, Project},
    list::{Board, IssueList, ListId, ListState, ProjectChoice},
};

/// How many opened issues Fettle keeps, besides the latest one.
const MOST_RECENT: u32 = 49;

impl Store {
    /// The issues of a list with the user's changes. A board keeps the order of Jira, and
    /// the others start with the issue that was opened or updated last.
    pub fn list(&self, id: &ListId) -> Result<IssueList, StoreError> {
        let snapshot = self.db.unchecked_transaction()?;
        let Some(state) = sync_state(&snapshot)? else {
            return Ok(IssueList {
                issues: Vec::new(),
                state: ListState::default(),
            });
        };
        let (list_id, list_state) = find_list(&snapshot, id)?.unzip();
        // Assigning an issue adds it to the user's list before Jira knows about it.
        let changed: Vec<String> = match id {
            ListId::Mine => queue::unsent(&snapshot, &state.account)?
                .into_iter()
                .map(|change| change.issue_id)
                .collect(),
            _ => Vec::new(),
        };
        let order = if has_order(id) {
            "position"
        } else {
            "updated_ms DESC, issues.id"
        };
        let mut issues = read_issues(
            &snapshot,
            &state,
            &format!(
                "FROM issues LEFT JOIN list_issues ON issue_id = issues.id AND list_id = ?1
                 WHERE issues.id IN (SELECT issue_id FROM list_issues WHERE list_id = ?1
 UNION ALL SELECT value FROM json_each(?2))
                 ORDER BY {order}"
            ),
            params![list_id, json(&changed)],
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
        let transaction = self.db.transaction()?;
        let mut changed = Changed::default();
        if set_list(&transaction, id, issue_ids)? {
            changed.lists.insert(id.clone());
        }
        changed.issues = remove_unused_issues(&transaction, &account(&transaction)?)?;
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

    /// Notes that the user has opened an issue. The last ones stay saved, even when they leave every
    /// other list.
    pub fn keep_issue(&mut self, issue_id: &str) -> Result<(), StoreError> {
        let transaction = self.db.transaction()?;
        let mut query = transaction.prepare(
            "SELECT issue_id FROM list_issues JOIN lists ON lists.id = list_id
             WHERE name = ?1 AND issue_id != ?2 ORDER BY position LIMIT ?3",
        )?;
        let others = query.query_map(
            params![json(&ListId::Recent), issue_id, MOST_RECENT],
            |row| row.get(0),
        )?;
        let ids = iter::once(Ok(issue_id.to_owned()))
            .chain(others)
            .collect::<Result<Vec<_>, _>>()?;
        drop(query);
        set_list(&transaction, &ListId::Recent, &ids)?;
        Ok(transaction.commit()?)
    }

    /// Issues that the user has changes or drafts for, but that are not saved.
    pub(crate) fn missing_issue_ids(&self, account: &str) -> Result<Vec<String>, StoreError> {
        let mut query = self.db.prepare(
            "SELECT issue_id FROM changes WHERE account = ?1 AND issue_id NOT IN (SELECT id FROM issues)
             UNION
             SELECT issue_id FROM drafts WHERE account = ?1 AND issue_id NOT IN (SELECT id FROM issues)",
        )?;
        let ids = query
            .query_map([account], |row| row.get(0))?
            .collect::<Result<_, _>>()?;
        Ok(ids)
    }

    /// All projects of the site with their boards, by name.
    pub fn projects(&self) -> Result<Vec<ProjectChoice>, StoreError> {
        let Some(state) = self.sync_state()? else {
            return Ok(Vec::new());
        };
        let mut boards = self.db.prepare("SELECT * FROM boards ORDER BY name")?;
        let boards: Vec<Board> = boards
            .query_map([], read_board)?
            .collect::<Result<_, _>>()?;
        let mut projects = self
            .db
            .prepare("SELECT * FROM projects WHERE account = ?1 ORDER BY name COLLATE NOCASE")?;
        let projects = projects
            .query_map([&state.account], |row| {
                let id: String = row.get("id")?;
                Ok(ProjectChoice {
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

    pub fn choose_project(&self, id: &str, is_chosen: bool) -> Result<(), StoreError> {
        self.db.execute(
            "UPDATE projects SET is_chosen = ?3 WHERE account = ?1 AND id = ?2",
            params![account(&self.db)?, id, is_chosen],
        )?;
        Ok(())
    }

    /// Replaces the projects of the site. The user's choice stays.
    pub fn save_projects(&mut self, projects: &[Project]) -> Result<(), StoreError> {
        let transaction = self.db.transaction()?;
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
        Ok(transaction.commit()?)
    }

    pub fn board(&self, id: &str) -> Result<Option<Board>, StoreError> {
        let board = self
            .db
            .query_row("SELECT * FROM boards WHERE id = ?1", [id], read_board)
            .optional()?;
        Ok(board)
    }

    pub fn save_board(&self, board: &Board) -> Result<(), StoreError> {
        self.db.execute(
            "INSERT OR REPLACE INTO boards (id, name, project_id, kind, columns, sprints)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
            params![
                board.id,
                board.name,
                board.project_id,
                json(&board.kind),
                board.columns.as_ref().map(json),
                json(&board.sprints),
            ],
        )?;
        Ok(())
    }

    /// Every priority of the site, the highest first.
    pub fn priorities(&self) -> Result<Vec<Priority>, StoreError> {
        self.choices("priorities")
    }

    pub fn save_priorities(&self, priorities: &[Priority]) -> Result<(), StoreError> {
        self.save_choices("priorities", &priorities)
    }

    /// Every label of the site.
    pub fn labels(&self) -> Result<Vec<String>, StoreError> {
        self.choices("labels")
    }

    pub fn save_labels(&self, labels: &[String]) -> Result<(), StoreError> {
        self.save_choices("labels", &labels)
    }

    fn choices<T: DeserializeOwned>(&self, what: &str) -> Result<Vec<T>, StoreError> {
        let choices = self
            .db
            .query_row(
                "SELECT choices FROM choices WHERE what = ?1",
                [what],
                |row| read_json(row, "choices"),
            )
            .optional()?;
        Ok(choices.unwrap_or_default())
    }

    fn save_choices(&self, what: &str, choices: &impl Serialize) -> Result<(), StoreError> {
        self.db.execute(
            "INSERT OR REPLACE INTO choices (what, choices) VALUES (?1, ?2)",
            [what, &json(choices)],
        )?;
        Ok(())
    }

    pub fn draft(&self, issue_id: &str, field: DraftField) -> Result<Option<Draft>, StoreError> {
        let Some(state) = self.sync_state()? else {
            return Ok(None);
        };
        let draft = self
            .db
            .query_row(
                "SELECT draft FROM drafts WHERE account = ?1 AND issue_id = ?2 AND field = ?3",
                [&state.account, issue_id, &json(&field)],
                |row| read_json(row, "draft"),
            )
            .optional()?;
        Ok(draft)
    }

    /// Saves an unfinished text. `None` removes it.
    pub fn save_draft(
        &self,
        issue_id: &str,
        field: DraftField,
        draft: Option<&Draft>,
    ) -> Result<(), StoreError> {
        let account = account(&self.db)?;
        match draft {
            Some(draft) => self.db.execute(
                "INSERT OR REPLACE INTO drafts (account, issue_id, field, draft)
                 VALUES (?1, ?2, ?3, ?4)",
                [&account, issue_id, &json(&field), &json(draft)],
            )?,
            None => self.db.execute(
                "DELETE FROM drafts WHERE account = ?1 AND issue_id = ?2 AND field = ?3",
                [&account, issue_id, &json(&field)],
            )?,
        };
        Ok(())
    }
}

fn account(db: &Connection) -> Result<String, StoreError> {
    let state = sync_state(db)?.ok_or(StoreError::NoAccount)?;
    Ok(state.account)
}

fn find_list(db: &Connection, id: &ListId) -> Result<Option<(i64, ListState)>, StoreError> {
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

/// Returns whether the window shows anything different now. The time alone does not count.
pub(super) fn set_list_state(
    db: &Connection,
    id: &ListId,
    state: &ListState,
) -> Result<bool, StoreError> {
    let is_same = find_list(db, id)?.is_some_and(|(_, previous)| {
        previous.synced.is_some() == state.synced.is_some()
            && ListState {
                synced: state.synced,
                ..previous
            } == *state
    });
    db.execute(
        "UPDATE lists SET state = ?2 WHERE id = ?1",
        params![add_list(db, id)?, json(state)],
    )?;
    Ok(!is_same)
}

pub(super) fn add_to_list(db: &Connection, id: &ListId, issue_id: &str) -> Result<(), StoreError> {
    db.execute(
        "INSERT OR IGNORE INTO list_issues (list_id, issue_id, position) VALUES (?1, ?2, 0)",
        params![add_list(db, id)?, issue_id],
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

/// Removes the issues that no list, change or draft of the user needs any more. Returns their IDs.
pub(super) fn remove_unused_issues(
    db: &Connection,
    account: &str,
) -> Result<BTreeSet<String>, StoreError> {
    let mut query = db.prepare(
        "DELETE FROM issues
         WHERE id NOT IN (SELECT issue_id FROM list_issues)
           AND id NOT IN (SELECT issue_id FROM changes WHERE account = ?1)
           AND id NOT IN (SELECT issue_id FROM drafts WHERE account = ?1)
         RETURNING id",
    )?;
    let ids = query
        .query_map([account], |row| row.get(0))?
        .collect::<Result<_, _>>()?;
    Ok(ids)
}

/// Whether the list has an order of its own. The others sort by time.
fn has_order(id: &ListId) -> bool {
    matches!(id, ListId::Board(_) | ListId::Recent)
}

fn read_board(row: &Row) -> rusqlite::Result<Board> {
    Ok(Board {
        id: row.get("id")?,
        name: row.get("name")?,
        project_id: row.get("project_id")?,
        kind: read_json(row, "kind")?,
        columns: read_json(row, "columns")?,
        sprints: read_json(row, "sprints")?,
    })
}
