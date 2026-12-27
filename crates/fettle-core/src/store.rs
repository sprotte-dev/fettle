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
        migrate(&mut db, MIGRATIONS)?;
        Ok(Self { db })
    }

    /// Makes the saved issues match a complete fetch: adds new ones, updates known ones and
    /// removes those that are no longer part of it.
    pub fn replace_issues(&mut self, issues: &[IssueDetails]) -> Result<(), StoreError> {
        let transaction = self.db.transaction()?;
        {
            let mut upsert = transaction.prepare(
                "INSERT INTO issues
                    (id, key, summary, status, status_category, priority, updated_ms, description)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)
                 ON CONFLICT (id) DO UPDATE SET
                    key = excluded.key,
                    summary = excluded.summary,
                    status = excluded.status,
                    status_category = excluded.status_category,
                    priority = excluded.priority,
                    updated_ms = excluded.updated_ms,
                    description = excluded.description",
            )?;
            for IssueDetails { issue, description } in issues {
                upsert.execute(params![
                    issue.id,
                    issue.key,
                    issue.summary,
                    issue.status,
                    issue.status_category.jira_key(),
                    issue.priority,
                    issue.updated.as_millisecond(),
                    description,
                ])?;
            }
        }
        let ids: Vec<&str> = issues
            .iter()
            .map(|details| details.issue.id.as_str())
            .collect();
        transaction.execute(
            "DELETE FROM issues WHERE id NOT IN (SELECT value FROM json_each(?1))",
            [serde_json::to_string(&ids).expect("a list of IDs is valid JSON")],
        )?;
        Ok(transaction.commit()?)
    }

    /// All saved issues, most recently updated first.
    pub fn issues(&self) -> Result<Vec<Issue>, StoreError> {
        let mut query = self.db.prepare(
            "SELECT id, key, summary, status, status_category, priority, updated_ms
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
    let updated_column = row.as_ref().column_index("updated_ms")?;
    let updated_ms = row.get(updated_column)?;
    Ok(Issue {
        id: row.get("id")?,
        key: row.get("key")?,
        summary: row.get("summary")?,
        status: row.get("status")?,
        status_category: StatusCategory::from_jira_key(&status_category),
        priority: row.get("priority")?,
        updated: Timestamp::from_millisecond(updated_ms)
            .map_err(|_| rusqlite::Error::IntegralValueOutOfRange(updated_column, updated_ms))?,
    })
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
