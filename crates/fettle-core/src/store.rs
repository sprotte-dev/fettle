use std::{
    collections::{HashMap, HashSet},
    fs::{self, File},
    io,
    path::Path,
};

use jiff::Timestamp;
use rusqlite::{
    Connection, OptionalExtension, Params, Row, TransactionBehavior, params, types::Type,
};
use serde::{Serialize, de::DeserializeOwned};

use self::lists::{remove_unused_issues, set_list, set_list_state};
use crate::{
    change::{Change, Edit, document},
    issue::{Comment, Fields, Issue, IssueDetails, Person, Search, Transition},
    list::{ListId, ListState},
};

mod lists;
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
    // Projects and boards need more fields and more lists. Everything saved so far stays, because
    // the user may be offline and have unsent changes. The next sync loads what is missing.
    "ALTER TABLE issues RENAME TO old_issues;
    CREATE TABLE issues (
        id TEXT PRIMARY KEY,
        key TEXT NOT NULL,
        summary TEXT NOT NULL,
        status TEXT NOT NULL,
        priority TEXT,
        assignee TEXT,
        updated_ms INTEGER NOT NULL,
        fields TEXT
    ) STRICT;
    INSERT INTO issues
        SELECT id, key, summary, status,
            iif(priority IS NULL, NULL, json_object('id', '', 'name', priority)),
            assignee, updated_ms, NULL
        FROM old_issues;
    -- Only the page of an issue needs these. They are long and would slow down every list.
    CREATE TABLE issue_details (
        issue_id TEXT PRIMARY KEY REFERENCES issues ON DELETE CASCADE,
        transitions TEXT,
        details_ms INTEGER,
        description TEXT,
        comments TEXT NOT NULL DEFAULT '[]',
        comment_count INTEGER NOT NULL DEFAULT 0
    ) STRICT;
    INSERT INTO issue_details
        SELECT id, transitions, updated_ms, description, comments, comment_count FROM old_issues;
    ALTER TABLE changes ADD COLUMN revision INTEGER NOT NULL DEFAULT 0;
    UPDATE sync SET fully_synced_ms = 0;
    CREATE TABLE lists (
        id INTEGER PRIMARY KEY,
        name TEXT NOT NULL UNIQUE, -- a ListId as JSON
        state TEXT NOT NULL
    ) STRICT;
    CREATE TABLE list_issues (
        list_id INTEGER NOT NULL REFERENCES lists ON DELETE CASCADE,
        issue_id TEXT NOT NULL,
        position INTEGER NOT NULL,
        PRIMARY KEY (list_id, issue_id)
    ) STRICT, WITHOUT ROWID;
    INSERT INTO lists (name, state)
        SELECT name, json_object(
            'synced', strftime('%Y-%m-%dT%H:%M:%fZ', synced_ms / 1000.0, 'unixepoch'),
            'isLoading', json('false'), 'error', NULL, 'isShortened', json('false'))
        FROM sync, (SELECT '{\"kind\":\"mine\"}' AS name UNION SELECT '{\"kind\":\"sprint\"}');
    INSERT INTO list_issues (list_id, issue_id, position)
        SELECT lists.id, old_issues.id, 0 FROM old_issues, lists, sync
        WHERE iif(name = '{\"kind\":\"sprint\"}', in_sprint, assignee ->> 'id' = user ->> 'id');
    DROP TABLE old_issues;
    CREATE TABLE projects (
        account TEXT NOT NULL,
        id TEXT NOT NULL,
        key TEXT NOT NULL,
        name TEXT NOT NULL,
        is_chosen INTEGER NOT NULL DEFAULT 0,
        PRIMARY KEY (account, id)
    ) STRICT;
    CREATE TABLE boards (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        project_id TEXT NOT NULL,
        kind TEXT NOT NULL,
        columns TEXT,
        sprints TEXT NOT NULL
    ) STRICT;
    CREATE TABLE choices (
        what TEXT PRIMARY KEY,
        choices TEXT NOT NULL
    ) STRICT;
    CREATE TABLE drafts (
        account TEXT NOT NULL,
        issue_id TEXT NOT NULL,
        field TEXT NOT NULL,
        draft TEXT NOT NULL,
        PRIMARY KEY (account, issue_id, field)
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
    #[error("Nothing has been loaded from Jira yet.")]
    NoAccount,
}

/// What a sync found in Jira.
pub struct Update {
    /// New and changed issues.
    pub issues: Vec<IssueDetails>,
    /// The IDs of all issues assigned to the user. Issues that are in no list any more are
    /// removed, unless the user still has changes or drafts for them.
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
        let account = &update.state.account;
        let mut changed_rows = 0;
        if sync_state(&transaction)?.is_some_and(|state| state.account != *account) {
            changed_rows += forget_jira(&transaction)?;
        }
        for issue in &update.issues {
            changed_rows += save_issue(&transaction, issue)?;
        }
        let state = ListState {
            synced: Some(update.state.synced),
            ..Default::default()
        };
        for (list, ids) in [
            (ListId::Mine, &update.mine),
            (ListId::Sprint, &update.in_sprint),
        ] {
            changed_rows += set_list(&transaction, &list, ids)?;
            set_list_state(&transaction, &list, &state)?;
        }
        changed_rows += remove_unused_issues(&transaction, account)?;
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
        read_issues(
            &snapshot,
            &state,
            "FROM issues ORDER BY updated_ms DESC, id",
            [],
        )
    }

    /// The saved issues that match the query, most recently updated first.
    pub fn search(&self, query: &str) -> Result<Vec<Issue>, StoreError> {
        let snapshot = self.db.unchecked_transaction()?;
        let Some(state) = sync_state(&snapshot)? else {
            return Ok(Vec::new());
        };
        let unsent = queue::unsent(&snapshot, &state.account)?;
        let summaries: HashMap<&str, &str> = unsent
            .iter()
            .filter_map(|change| match &change.edit {
                Edit::Summary(summary) => Some((change.issue_id.as_str(), summary.as_str())),
                _ => None,
            })
            .collect();
        // Reading the other columns of every issue would take most of the time.
        let mut keys = snapshot.prepare("SELECT id, key, summary FROM issues")?;
        let search = Search::new(query);
        let mut found: Vec<String> = Vec::new();
        let mut rows = keys.query([])?;
        while let Some(row) = rows.next()? {
            let (id, key, summary): (String, String, String) = row.try_into()?;
            let summary = summaries.get(id.as_str()).copied().unwrap_or(&summary);
            if search.finds(&key, summary) {
                found.push(id);
            }
        }
        read_issues(
            &snapshot,
            &state,
            "FROM issues WHERE issues.id IN (SELECT value FROM json_each(?1))
             ORDER BY updated_ms DESC, id",
            [json(&found)],
        )
    }

    pub fn id_of_key(&self, key: &str) -> Result<Option<String>, StoreError> {
        let id = self
            .db
            .query_row("SELECT id FROM issues WHERE key = ?1", [key], |row| {
                row.get(0)
            })
            .optional()?;
        Ok(id)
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
        if details.issue.status.id != status_in_jira.id
            && let Some(transitions) = &mut details.transitions
        {
            transitions.retain(|transition| transition.to.id != status_in_jira.id);
            transitions.push(Transition {
                id: String::new(),
                to: status_in_jira,
                needs_input: false,
                resolutions: Vec::new(),
            });
        }
        for change in unsent.iter().filter(|change| change.issue_id == id) {
            match &change.edit {
                Edit::Description(description) => details.description = description.clone(),
                Edit::Comment(text) => {
                    details.comment_count += 1;
                    details.comments.push(Comment {
                        id: format!("waiting-{}", change.id),
                        author: Some(state.user.name.clone()),
                        created: change.created,
                        body: document(text),
                        is_waiting: true,
                    });
                }
                // `show_changes` has applied the others.
                _ => {}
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

/// Clears what was loaded with another account, because two sites can use the same issue IDs. The
/// user's changes, drafts and chosen projects stay for when they return.
fn forget_jira(db: &Connection) -> rusqlite::Result<usize> {
    for table in ["list_issues", "lists", "people", "boards", "choices"] {
        db.execute(&format!("DELETE FROM {table}"), [])?;
    }
    db.execute("DELETE FROM issues", [])
}

/// Returns the number of changed rows, which is 0 when the issue is the same as before. Parts of
/// the issue that are not loaded keep their saved value.
fn save_issue(db: &Connection, details: &IssueDetails) -> Result<usize, StoreError> {
    let issue = &details.issue;
    let mut upsert = db.prepare_cached(
        "INSERT INTO issues (id, key, summary, status, priority, assignee, updated_ms, fields)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)
         ON CONFLICT DO UPDATE SET
            key = excluded.key,
            summary = excluded.summary,
            status = excluded.status,
            priority = excluded.priority,
            assignee = excluded.assignee,
            updated_ms = excluded.updated_ms,
            fields = excluded.fields
         WHERE (key, summary, status, priority, assignee, updated_ms, fields)
            IS NOT (excluded.key, excluded.summary, excluded.status, excluded.priority,
                excluded.assignee, excluded.updated_ms, excluded.fields)",
    )?;
    let mut rows = upsert.execute(params![
        issue.id,
        issue.key,
        issue.summary,
        json(&issue.status),
        issue.priority.as_ref().map(json),
        issue.assignee.as_ref().map(json),
        issue.updated.as_millisecond(),
        issue.is_complete.then(|| json(&issue.fields)),
    ])?;
    if let Some(transitions) = &details.transitions {
        let mut upsert = db.prepare_cached(
            "INSERT INTO issue_details (issue_id, transitions) VALUES (?1, ?2)
             ON CONFLICT DO UPDATE SET transitions = excluded.transitions
             WHERE transitions IS NOT excluded.transitions",
        )?;
        rows += upsert.execute([&issue.id, &json(transitions)])?;
    }
    if let Some(details_from) = details.details_from {
        let mut upsert = db.prepare_cached(
            "INSERT INTO issue_details
                (issue_id, details_ms, description, comments, comment_count)
             VALUES (?1, ?2, ?3, ?4, ?5)
             ON CONFLICT DO UPDATE SET
                details_ms = excluded.details_ms,
                description = excluded.description,
                comments = excluded.comments,
                comment_count = excluded.comment_count
             WHERE (details_ms, description, comments, comment_count)
                IS NOT (excluded.details_ms, excluded.description, excluded.comments,
                    excluded.comment_count)",
        )?;
        rows += upsert.execute(params![
            issue.id,
            details_from.as_millisecond(),
            details.description,
            json(&details.comments),
            details.comment_count,
        ])?;
    }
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
        .query_row(
            &format!(
                "SELECT {LIST_COLUMNS}, {IN_SPRINT}, transitions, details_ms, description,
 coalesce(comments, '[]') AS comments, coalesce(comment_count, 0) AS comment_count
 FROM issues LEFT JOIN issue_details ON issue_id = issues.id WHERE issues.id = ?1"
            ),
            [id],
            |row| {
                Ok(IssueDetails {
                    issue: read_issue(row)?,
                    details_from: read_optional_time(row, "details_ms")?,
                    description: row.get("description")?,
                    transitions: read_json(row, "transitions")?,
                    comments: read_json(row, "comments")?,
                    comment_count: row.get("comment_count")?,
                })
            },
        )
        .optional()?;
    Ok(details)
}

/// Every column that `read_issue` needs, except for `IN_SPRINT`.
const LIST_COLUMNS: &str =
    "issues.id, key, summary, status, priority, assignee, updated_ms, fields";
const IN_SPRINT: &str = r#"issues.id IN (
        SELECT issue_id FROM list_issues JOIN lists ON lists.id = list_id
        WHERE name = '{"kind":"sprint"}'
    ) AS in_sprint"#;

/// Reads issues with the user's changes. `rest` is the query from `FROM` on.
fn read_issues(
    db: &Connection,
    state: &SyncState,
    rest: &str,
    params: impl Params,
) -> Result<Vec<Issue>, StoreError> {
    let unsent = queue::unsent(db, &state.account)?;
    let mut query = db.prepare(&format!("SELECT {LIST_COLUMNS}, {IN_SPRINT} {rest}"))?;
    let issues = query
        .query_map(params, |row| {
            let mut issue = read_issue(row)?;
            show_changes(&mut issue, &unsent, &state.user);
            Ok(issue)
        })?
        .collect::<Result<_, _>>()?;
    Ok(issues)
}

/// `show_changes` fills in `is_mine`, because it depends on unsent changes too.
fn read_issue(row: &Row) -> rusqlite::Result<Issue> {
    let fields: Option<Fields> = read_json(row, "fields")?;
    Ok(Issue {
        id: row.get("id")?,
        key: row.get("key")?,
        summary: row.get("summary")?,
        status: read_json(row, "status")?,
        priority: read_json(row, "priority")?,
        assignee: read_json(row, "assignee")?,
        updated: read_time(row, "updated_ms")?,
        is_mine: false,
        in_sprint: row.get("in_sprint")?,
        is_complete: fields.is_some(),
        fields: fields.unwrap_or_default(),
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

fn read_optional_time(row: &Row, column: &str) -> rusqlite::Result<Option<Timestamp>> {
    match row.get::<_, Option<i64>>(column)? {
        Some(_) => read_time(row, column).map(Some),
        None => Ok(None),
    }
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
    /// A database of version 4 with issues, a waiting and a rejected change, as Fettle left it.
    const V4_DATA: &str = r#"
        INSERT INTO sync VALUES (1, 'me example', 'https://example.atlassian.net',
            '{"id":"me","name":"Demo Person"}', 1798365600000, 1798365600000);
        INSERT INTO issues VALUES
            ('1', 'DEMO-1', 'Kettle does not whistle',
             '{"id":"1","name":"To Do","category":"toDo"}', 'High',
             '{"id":"me","name":"Demo Person"}', 1798365000000, 0,
             '{"type":"doc","content":[]}',
             '[{"id":"t2","to":{"id":"2","name":"Doing","category":"inProgress"},"needsInput":false}]',
             '[]', 0),
            ('2', 'DEMO-2', 'Order more tea',
             '{"id":"1","name":"To Do","category":"toDo"}', NULL,
             '{"id":"sam","name":"Sam Potter"}', 1798364000000, 1, NULL, '[]', '[]', 0);
        INSERT INTO changes VALUES
            (1, 'me example', '1', 'DEMO-1',
             '{"field":"status","value":{"id":"2","name":"Doing","category":"inProgress"}}',
             '{"field":"status","value":{"id":"1","name":"To Do","category":"toDo"}}',
             0, NULL, 1798365500000),
            (2, 'me example', '2', 'DEMO-2', '{"field":"comment","value":"Green tea"}', NULL,
             1, '{"reason":"No permission","isConflict":false}', 1798365500000);
    "#;

    #[test]
    fn version_4_keeps_its_issues_and_unsent_changes_without_a_connection() {
        let folder = tempfile::TempDir::new().unwrap();
        let path = folder.path().join("fettle.db");
        let mut db = Connection::open(&path).unwrap();
        migrate(&mut db, &MIGRATIONS[..4]).unwrap();
        db.execute_batch(V4_DATA).unwrap();
        drop(db);

        let mut store = Store::open(&path).unwrap();

        let mine = store.list(&ListId::Mine).unwrap();
        assert!(mine.state.synced.is_some());
        let [kettle] = &mine.issues[..] else {
            panic!("one issue is mine: {mine:?}");
        };
        assert_eq!(kettle.status.name, "Doing");
        assert_eq!(kettle.priority.as_ref().unwrap().name, "High");
        assert!(!kettle.is_complete);
        let sprint = store.list(&ListId::Sprint).unwrap();
        assert_eq!(sprint.issues[0].key, "DEMO-2");
        let details = store.issue("1").unwrap().unwrap();
        assert_eq!(details.details_from, Some(details.issue.updated));
        assert!(details.description.is_some());
        assert_eq!(store.issue("2").unwrap().unwrap().issue.priority, None);

        // The next sync loads everything, and both changes can still be sent.
        let state = store.sync_state().unwrap().unwrap();
        assert_eq!(state.fully_synced, Timestamp::UNIX_EPOCH);
        let changes = store.changes().unwrap();
        assert_eq!((changes.waiting, changes.rejected.len()), (1, 1));
        store.retry_change(2).unwrap();
        let change = store.next_change("me example").unwrap().unwrap();
        assert!(store.begin_attempt(&change).unwrap());
        store.settle(&change, queue::Outcome::Applied).unwrap();
        assert_eq!(store.changes().unwrap().waiting, 1);
    }
}
