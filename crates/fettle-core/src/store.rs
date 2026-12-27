use std::{
    collections::HashSet,
    env,
    fs::{self, File},
    io,
    path::{Path, PathBuf},
};

use jiff::Timestamp;
use rusqlite::{Connection, OptionalExtension, Row, TransactionBehavior, params, types::Type};
use serde::{Serialize, de::DeserializeOwned};

use crate::{
    change::{Change, Edit, document},
    issue::{Comment, Issue, IssueDetails, Person, Transition},
};

pub(crate) mod queue;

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
    // Changing issues needs more than what is saved so far, and Jira has all of it.
    "DROP TABLE issues;
    CREATE TABLE issues (
        id TEXT PRIMARY KEY,
        key TEXT NOT NULL,
        summary TEXT NOT NULL,
        status TEXT NOT NULL, -- JSON, like everything below that has more than one part
        priority TEXT,
        assignee TEXT,
        updated_ms INTEGER NOT NULL,
        in_sprint INTEGER NOT NULL DEFAULT 0,
        -- The list does not need the rest. Behind the other columns, it does not slow the list down.
        description TEXT,
        transitions TEXT NOT NULL,
        comments TEXT NOT NULL,
        comment_count INTEGER NOT NULL
    ) STRICT;
    DROP TABLE sync;
    CREATE TABLE sync (
        id INTEGER PRIMARY KEY CHECK (id = 1),
        account TEXT NOT NULL,
        site TEXT NOT NULL,
        user TEXT NOT NULL,
        synced_ms INTEGER NOT NULL,
        fully_synced_ms INTEGER NOT NULL
    ) STRICT;
    CREATE TABLE people (
        project TEXT PRIMARY KEY,
        people TEXT NOT NULL
    ) STRICT;
    CREATE TABLE changes (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        account TEXT NOT NULL,
        issue_id TEXT NOT NULL,
        issue_key TEXT NOT NULL,
        edit TEXT NOT NULL,
        before TEXT,
        attempts INTEGER NOT NULL DEFAULT 0,
        rejection TEXT,
        created_ms INTEGER NOT NULL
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
    #[error("This issue is no longer saved in Fettle.")]
    UnknownIssue,
}

/// What a sync found in Jira.
pub struct Update {
    /// New and changed issues.
    pub issues: Vec<IssueDetails>,
    /// The IDs of all issues assigned to the user. Issues in neither list are removed, unless
    /// the user still has changes for them.
    pub mine: Vec<String>,
    /// The IDs of all issues in the current sprints.
    pub in_sprint: Vec<String>,
    pub state: SyncState,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SyncState {
    /// The Jira login the saved issues belong to.
    pub account: String,
    /// The address of the Jira site.
    pub site: String,
    pub user: Person,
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
        for issue in &update.issues {
            changed_rows += save_issue(&transaction, issue)?;
        }
        changed_rows += transaction.execute(
            "DELETE FROM issues
             WHERE id NOT IN (SELECT value FROM json_each(?1))
               AND id NOT IN (SELECT value FROM json_each(?2))
               AND id NOT IN (SELECT issue_id FROM changes WHERE account = ?3)",
            [
                &json(&update.mine),
                &json(&update.in_sprint),
                &update.state.account,
            ],
        )?;
        changed_rows += transaction.execute(
            "UPDATE issues SET in_sprint = NOT in_sprint
             WHERE in_sprint != (id IN (SELECT value FROM json_each(?1)))",
            [json(&update.in_sprint)],
        )?;
        transaction.execute(
            "INSERT OR REPLACE INTO sync (id, account, site, user, synced_ms, fully_synced_ms)
             VALUES (1, ?1, ?2, ?3, ?4, ?5)",
            params![
                update.state.account,
                update.state.site,
                json(&update.state.user),
                update.state.synced.as_millisecond(),
                update.state.fully_synced.as_millisecond(),
            ],
        )?;
        if update.state.synced == update.state.fully_synced {
            transaction.execute("DELETE FROM people", [])?;
        }
        transaction.commit()?;
        Ok(changed_rows > 0)
    }

    /// `None` before the first sync.
    pub fn sync_state(&self) -> Result<Option<SyncState>, StoreError> {
        sync_state(&self.db)
    }

    /// Keeps other Fettle processes from sending the same changes until the file is closed. This
    /// waits for its turn.
    pub(crate) fn lock_sync(&self) -> impl FnOnce() -> io::Result<File> + use<> {
        let path = Path::new(self.db.path().unwrap_or_default()).with_extension("lock");
        move || {
            let file = File::create(path)?;
            file.lock()?;
            Ok(file)
        }
    }

    /// All saved issues with the user's changes, most recently updated first.
    pub fn issues(&self) -> Result<Vec<Issue>, StoreError> {
        // Otherwise a change that is sent right now could be missing in both tables.
        let snapshot = self.db.unchecked_transaction()?;
        let Some(state) = sync_state(&snapshot)? else {
            return Ok(Vec::new());
        };
        let unsent = queue::unsent(&snapshot, &state.account)?;
        let mut query = snapshot.prepare(
            "SELECT id, key, summary, status, priority, assignee, updated_ms, in_sprint
             FROM issues ORDER BY updated_ms DESC, id",
        )?;
        let issues = query
            .query_map([], |row| {
                let mut issue = read_issue(row)?;
                show_changes(&mut issue, &unsent, &state.user);
                Ok(issue)
            })?
            .collect::<Result<_, _>>()?;
        Ok(issues)
    }

    pub(crate) fn issue_ids(&self) -> Result<HashSet<String>, StoreError> {
        let mut query = self.db.prepare("SELECT id FROM issues")?;
        let ids = query
            .query_map([], |row| row.get(0))?
            .collect::<Result<_, _>>()?;
        Ok(ids)
    }

    /// One saved issue with everything its page shows. `None` when it is no longer saved.
    pub fn issue(&self, id: &str) -> Result<Option<IssueDetails>, StoreError> {
        let snapshot = self.db.unchecked_transaction()?;
        let (Some(state), Some(mut details)) =
            (sync_state(&snapshot)?, issue_in_jira(&snapshot, id)?)
        else {
            return Ok(None);
        };
        let status_in_jira = details.issue.status.clone();
        let unsent = queue::unsent(&snapshot, &state.account)?;
        show_changes(&mut details.issue, &unsent, &state.user);

        // Until the new status is sent, the user can always go back.
        if details.issue.status.id != status_in_jira.id {
            details
                .transitions
                .retain(|transition| transition.to.id != status_in_jira.id);
            details.transitions.push(Transition {
                id: String::new(),
                to: status_in_jira,
                needs_input: false,
            });
        }
        for change in unsent.iter().filter(|change| change.issue_id == id) {
            if let Edit::Comment(text) = &change.edit {
                details.comment_count += 1;
                details.comments.push(Comment {
                    id: format!("waiting-{}", change.id),
                    author: Some(state.user.name.clone()),
                    created: change.created,
                    body: document(text),
                    is_waiting: true,
                });
            }
        }
        Ok(Some(details))
    }

    /// The page of an issue in the browser.
    pub fn issue_url(&self, id: &str) -> Result<String, StoreError> {
        let url = self
            .db
            .query_row(
                "SELECT site || '/browse/' || key FROM sync, issues WHERE issues.id = ?1",
                [id],
                |row| row.get(0),
            )
            .optional()?;
        url.ok_or(StoreError::UnknownIssue)
    }

    /// Everyone who can be assigned to the issue: the user first, then by name.
    pub fn assignable_people(&self, issue_id: &str) -> Result<Vec<Person>, StoreError> {
        let Some(SyncState { user, .. }) = self.sync_state()? else {
            return Ok(Vec::new());
        };
        let people: Option<Vec<Person>> = self
            .db
            .query_row(
                &format!(
                    "SELECT people FROM people JOIN issues ON project = {PROJECT}
                     WHERE issues.id = ?1"
                ),
                [issue_id],
                |row| read_json(row, "people"),
            )
            .optional()?;
        let mut people = people.unwrap_or_default();
        people.retain(|person| person.id != user.id);
        people.sort_by_cached_key(|person| person.name.to_lowercase());
        people.insert(0, user);
        Ok(people)
    }

    /// The projects whose assignable people are not known yet.
    pub(crate) fn projects_without_people(&self) -> Result<Vec<String>, StoreError> {
        let mut query = self.db.prepare(&format!(
            "SELECT DISTINCT {PROJECT} FROM issues
             WHERE {PROJECT} NOT IN (SELECT project FROM people)"
        ))?;
        let projects = query
            .query_map([], |row| row.get(0))?
            .collect::<Result<_, _>>()?;
        Ok(projects)
    }

    pub(crate) fn save_people(&self, project: &str, people: &[Person]) -> Result<(), StoreError> {
        self.db.execute(
            "INSERT OR REPLACE INTO people (project, people) VALUES (?1, ?2)",
            [project, &json(&people)],
        )?;
        Ok(())
    }
}

/// The project key at the start of an issue key.
const PROJECT: &str = "substr(issues.key, 1, instr(issues.key, '-') - 1)";

/// Returns the number of changed rows, which is 0 when the issue is the same as before.
fn save_issue(db: &Connection, details: &IssueDetails) -> Result<usize, StoreError> {
    let issue = &details.issue;
    let mut upsert = db.prepare_cached(
        "INSERT INTO issues
            (id, key, summary, status, priority, assignee, updated_ms, description, transitions,
             comments, comment_count)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11)
         ON CONFLICT (id) DO UPDATE SET
            key = excluded.key,
            summary = excluded.summary,
            status = excluded.status,
            priority = excluded.priority,
            assignee = excluded.assignee,
            updated_ms = excluded.updated_ms,
            description = excluded.description,
            transitions = excluded.transitions,
            comments = excluded.comments,
            comment_count = excluded.comment_count
         WHERE (key, summary, status, priority, assignee, updated_ms, description, transitions,
                comments, comment_count)
            IS NOT (excluded.key, excluded.summary, excluded.status, excluded.priority,
                excluded.assignee, excluded.updated_ms, excluded.description,
                excluded.transitions, excluded.comments, excluded.comment_count)",
    )?;
    let rows = upsert.execute(params![
        issue.id,
        issue.key,
        issue.summary,
        json(&issue.status),
        issue.priority,
        issue.assignee.as_ref().map(json),
        issue.updated.as_millisecond(),
        details.description,
        json(&details.transitions),
        json(&details.comments),
        details.comment_count,
    ])?;
    Ok(rows)
}

fn sync_state(db: &Connection) -> Result<Option<SyncState>, StoreError> {
    let state = db
        .query_row("SELECT * FROM sync", [], |row| {
            Ok(SyncState {
                account: row.get("account")?,
                site: row.get("site")?,
                user: read_json(row, "user")?,
                synced: read_time(row, "synced_ms")?,
                fully_synced: read_time(row, "fully_synced_ms")?,
            })
        })
        .optional()?;
    Ok(state)
}

/// The issue without the changes that Jira does not have yet.
fn issue_in_jira(db: &Connection, id: &str) -> Result<Option<IssueDetails>, StoreError> {
    let details = db
        .query_row("SELECT * FROM issues WHERE id = ?1", [id], |row| {
            Ok(IssueDetails {
                issue: read_issue(row)?,
                description: row.get("description")?,
                transitions: read_json(row, "transitions")?,
                comments: read_json(row, "comments")?,
                comment_count: row.get("comment_count")?,
            })
        })
        .optional()?;
    Ok(details)
}

/// `show_changes` fills in `is_mine`, because it depends on unsent changes too.
fn read_issue(row: &Row) -> rusqlite::Result<Issue> {
    Ok(Issue {
        id: row.get("id")?,
        key: row.get("key")?,
        summary: row.get("summary")?,
        status: read_json(row, "status")?,
        priority: row.get("priority")?,
        assignee: read_json(row, "assignee")?,
        updated: read_time(row, "updated_ms")?,
        is_mine: false,
        in_sprint: row.get("in_sprint")?,
    })
}

fn show_changes(issue: &mut Issue, unsent: &[Change], user: &Person) {
    for change in unsent {
        if change.issue_id == issue.id {
            change.edit.apply_to(issue);
        }
    }
    issue.is_mine = issue.assignee.as_ref().is_some_and(|a| a.id == user.id);
}

fn read_time(row: &Row, column: &str) -> rusqlite::Result<Timestamp> {
    let index = row.as_ref().column_index(column)?;
    let milliseconds = row.get(index)?;
    Timestamp::from_millisecond(milliseconds)
        .map_err(|_| rusqlite::Error::IntegralValueOutOfRange(index, milliseconds))
}

fn json(value: &impl Serialize) -> String {
    serde_json::to_string(value).expect("saved values are valid JSON")
}

/// Reads an empty column like the JSON value `null`.
fn read_json<T: DeserializeOwned>(row: &Row, column: &str) -> rusqlite::Result<T> {
    let index = row.as_ref().column_index(column)?;
    let text: Option<String> = row.get(index)?;
    serde_json::from_str(text.as_deref().unwrap_or("null")).map_err(|error| {
        rusqlite::Error::FromSqlConversionFailure(index, Type::Text, Box::new(error))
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
