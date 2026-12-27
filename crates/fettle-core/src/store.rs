use std::{
    env, fs, io,
    path::{Path, PathBuf},
};

use jiff::Timestamp;
use rusqlite::{Connection, OptionalExtension, Row, TransactionBehavior, params};

use crate::issue::{Issue, IssueDetails, StatusCategory};

/// Each entry upgrades the database by one version. Never edit an entry that has been released,
/// add a new one instead.
const MIGRATIONS: &[&str] = &[
    "CREATE TABLE issues (
        id TEXT PRIMARY KEY,
        key TEXT NOT NULL,
        summary TEXT NOT NULL,
        status TEXT NOT NULL,
        priority TEXT,
        updated_ms INTEGER NOT NULL
    ) STRICT",
    // Issues saved before this version have no category. Jira still has them, so fetching them
    // again is better than showing a wrong one.
    "DELETE FROM issues;
    ALTER TABLE issues ADD COLUMN status_category TEXT NOT NULL DEFAULT 'new';
    ALTER TABLE issues ADD COLUMN description TEXT;",
    // Until now, only issues of the user were saved. The empty sync table makes the next sync a
    // full one, which fills in the missing assignees.
    "ALTER TABLE issues ADD COLUMN assignee TEXT;
    ALTER TABLE issues ADD COLUMN is_mine INTEGER NOT NULL DEFAULT 1;
    ALTER TABLE issues ADD COLUMN in_sprint INTEGER NOT NULL DEFAULT 0;
    CREATE TABLE sync (
        id INTEGER PRIMARY KEY CHECK (id = 1),
        account TEXT NOT NULL,
        synced_ms INTEGER NOT NULL,
        fully_synced_ms INTEGER NOT NULL
    ) STRICT",
];

#[derive(Debug, thiserror::Error)]
pub enum StoreError {
    #[error("The folder for the local database could not be created: {0}")]
    Folder(#[from] io::Error),
    #[error("The local database could not be used: {0}")]
    Database(#[from] rusqlite::Error),
    #[error(
        "The local database was created by a newer version of Fettle. Update Fettle to open it."
    )]
    TooNew,
}

/// What a sync found in Jira.
pub struct Update {
    /// New and changed issues.
    pub issues: Vec<IssueDetails>,
    /// The IDs of all issues assigned to the user. Issues in neither list are removed.
    pub mine: Vec<String>,
    /// The IDs of all issues in the current sprints.
    pub in_sprint: Vec<String>,
    pub state: SyncState,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SyncState {
    /// The Jira login the saved issues belong to.
    pub account: String,
    pub synced: Timestamp,
    /// The last time all issues were loaded instead of only the changed ones.
    pub fully_synced: Timestamp,
}

/// The issues saved on this Mac.
pub struct Store {
    db: Connection,
}

impl Store {
    /// Where Fettle keeps its database: `~/Library/Application Support/dev.sprotte.fettle/fettle.db`.
    pub fn default_path() -> PathBuf {
        env::home_dir()
            .expect("every macOS user has a home folder")
            .join("Library/Application Support/dev.sprotte.fettle/fettle.db")
    }

    /// Opens the database, creating or upgrading it when needed.
    pub fn open(path: &Path) -> Result<Self, StoreError> {
        if let Some(folder) = path.parent() {
            fs::create_dir_all(folder)?;
        }
        let mut db = Connection::open(path)?;
        // Lets the window read while a sync is writing.
        db.pragma_update(None, "journal_mode", "WAL")?;
        migrate(&mut db, MIGRATIONS)?;
        Ok(Self { db })
    }

    /// Applies what a sync found. Returns whether anything visible changed.
    pub fn apply(&mut self, update: &Update) -> Result<bool, StoreError> {
        let transaction = self.db.transaction()?;
        let mut changed_rows = 0;
        {
            // The condition at the end skips issues that are the same as before.
            let mut upsert = transaction.prepare(
                "INSERT INTO issues
                    (id, key, summary, status, status_category, priority, assignee, updated_ms,
                     description, is_mine, in_sprint)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, 0, 0)
                 ON CONFLICT (id) DO UPDATE SET
                    key = excluded.key,
                    summary = excluded.summary,
                    status = excluded.status,
                    status_category = excluded.status_category,
                    priority = excluded.priority,
                    assignee = excluded.assignee,
                    updated_ms = excluded.updated_ms,
                    description = excluded.description
                 WHERE (key, summary, status, status_category, priority, assignee, updated_ms,
                        description)
                    IS NOT (excluded.key, excluded.summary, excluded.status,
                        excluded.status_category, excluded.priority, excluded.assignee,
                        excluded.updated_ms, excluded.description)",
            )?;
            for IssueDetails { issue, description } in &update.issues {
                changed_rows += upsert.execute(params![
                    issue.id,
                    issue.key,
                    issue.summary,
                    issue.status,
                    issue.status_category.jira_key(),
                    issue.priority,
                    issue.assignee,
                    issue.updated.as_millisecond(),
                    description,
                ])?;
            }
        }
        let (mine, in_sprint) = (json_list(&update.mine), json_list(&update.in_sprint));
        let lists = [&mine, &in_sprint];
        changed_rows += transaction.execute(
            "DELETE FROM issues
             WHERE id NOT IN (SELECT value FROM json_each(?1))
               AND id NOT IN (SELECT value FROM json_each(?2))",
            lists,
        )?;
        changed_rows += transaction.execute(
            "UPDATE issues SET
                is_mine = id IN (SELECT value FROM json_each(?1)),
                in_sprint = id IN (SELECT value FROM json_each(?2))
             WHERE is_mine != (id IN (SELECT value FROM json_each(?1)))
                OR in_sprint != (id IN (SELECT value FROM json_each(?2)))",
            lists,
        )?;
        transaction.execute(
            "INSERT OR REPLACE INTO sync (id, account, synced_ms, fully_synced_ms)
             VALUES (1, ?1, ?2, ?3)",
            params![
                update.state.account,
                update.state.synced.as_millisecond(),
                update.state.fully_synced.as_millisecond(),
            ],
        )?;
        transaction.commit()?;
        Ok(changed_rows > 0)
    }

    /// `None` before the first sync.
    pub fn sync_state(&self) -> Result<Option<SyncState>, StoreError> {
        let state = self
            .db
            .query_row("SELECT * FROM sync", [], |row| {
                Ok(SyncState {
                    account: row.get("account")?,
                    synced: read_time(row, "synced_ms")?,
                    fully_synced: read_time(row, "fully_synced_ms")?,
                })
            })
            .optional()?;
        Ok(state)
    }

    /// All saved issues, most recently updated first.
    pub fn issues(&self) -> Result<Vec<Issue>, StoreError> {
        let mut query = self.db.prepare(
            "SELECT id, key, summary, status, status_category, priority, assignee, updated_ms,
                is_mine, in_sprint
             FROM issues ORDER BY updated_ms DESC, id",
        )?;
        let issues = query.query_map([], read_issue)?.collect::<Result<_, _>>()?;
        Ok(issues)
    }

    /// One saved issue with its description. `None` when it is no longer saved.
    pub fn issue(&self, id: &str) -> Result<Option<IssueDetails>, StoreError> {
        let details = self
            .db
            .query_row("SELECT * FROM issues WHERE id = ?1", [id], |row| {
                Ok(IssueDetails {
                    issue: read_issue(row)?,
                    description: row.get("description")?,
                })
            })
            .optional()?;
        Ok(details)
    }
}

fn read_issue(row: &Row) -> rusqlite::Result<Issue> {
    let status_category: String = row.get("status_category")?;
    Ok(Issue {
        id: row.get("id")?,
        key: row.get("key")?,
        summary: row.get("summary")?,
        status: row.get("status")?,
        status_category: StatusCategory::from_jira_key(&status_category),
        priority: row.get("priority")?,
        assignee: row.get("assignee")?,
        updated: read_time(row, "updated_ms")?,
        is_mine: row.get("is_mine")?,
        in_sprint: row.get("in_sprint")?,
    })
}

fn read_time(row: &Row, column: &str) -> rusqlite::Result<Timestamp> {
    let index = row.as_ref().column_index(column)?;
    let milliseconds = row.get(index)?;
    Timestamp::from_millisecond(milliseconds)
        .map_err(|_| rusqlite::Error::IntegralValueOutOfRange(index, milliseconds))
}

fn json_list(ids: &[String]) -> String {
    serde_json::to_string(ids).expect("a list of IDs is valid JSON")
}

/// Runs the migrations this database has not seen yet. Either all of them succeed or the
/// database stays as it was.
fn migrate(db: &mut Connection, migrations: &[&str]) -> Result<(), StoreError> {
    // Most starts have nothing to upgrade and should not wait for the write lock.
    if user_version(db)? as usize == migrations.len() {
        return Ok(());
    }

    // Taking the write lock first keeps the app and the CLI from upgrading at the same time.
    let transaction = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
    let version = user_version(&transaction)?;
    let pending = migrations
        .get(version as usize..)
        .ok_or(StoreError::TooNew)?;
    for migration in pending {
        transaction.execute_batch(migration)?;
    }
    transaction.pragma_update(None, "user_version", migrations.len() as u32)?;
    Ok(transaction.commit()?)
}

fn user_version(db: &Connection) -> rusqlite::Result<u32> {
    db.pragma_query_value(None, "user_version", |row| row.get(0))
}

#[cfg(test)]
mod tests {
    use super::*;

    const V1: &str = "CREATE TABLE notes (text TEXT)";
    const V2: &str = "ALTER TABLE notes ADD COLUMN pinned INTEGER NOT NULL DEFAULT 0";

    fn database_at_version_1() -> Connection {
        let mut db = Connection::open_in_memory().unwrap();
        migrate(&mut db, &[V1]).unwrap();
        db.execute("INSERT INTO notes VALUES ('keep me')", [])
            .unwrap();
        db
    }

    #[test]
    fn upgrading_keeps_existing_data() {
        let mut db = database_at_version_1();

        migrate(&mut db, &[V1, V2]).unwrap();

        let note: (String, i64) = db
            .query_row("SELECT text, pinned FROM notes", [], |row| {
                Ok((row.get(0)?, row.get(1)?))
            })
            .unwrap();
        assert_eq!(note, ("keep me".into(), 0));
    }

    #[test]
    fn a_failed_upgrade_changes_nothing() {
        let mut db = database_at_version_1();

        assert!(migrate(&mut db, &[V1, V2, "not SQL"]).is_err());

        assert!(db.prepare("SELECT pinned FROM notes").is_err());
        migrate(&mut db, &[V1, V2]).unwrap();
    }

    #[test]
    fn refuses_a_database_from_a_newer_version() {
        let mut db = database_at_version_1();

        assert!(matches!(migrate(&mut db, &[]), Err(StoreError::TooNew)));
    }
}
