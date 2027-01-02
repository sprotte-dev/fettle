use std::{
    collections::BTreeSet,
    fs::{self, File},
    io,
    ops::Deref,
    path::{Path, PathBuf},
};

use jiff::Timestamp;
use rusqlite::{
    Connection, OptionalExtension, Params, Row, Savepoint, Transaction, TransactionBehavior,
    params, types::Type,
};
use serde::{Serialize, de::DeserializeOwned};

use self::{
    issues::{expect_account, save_all},
    lists::{remove_unused_issues, set_list, set_list_state},
};
use crate::{
    issue::{IssueDetails, Person},
    list::{ListId, ListState},
};

mod create;
mod fields;
mod filters;
pub(crate) mod inbox;
mod issues;
mod list_fields;
mod lists;
mod owner;
mod pictures;
pub(crate) mod queue;
mod releases;
pub mod several;
mod statuses;

pub use self::owner::Owner;
pub(crate) use self::owner::{Claims, read_claims};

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
    // Everything about an issue that is not text: attachments, links and subtasks. NULL until
    // Jira has sent it.
    "ALTER TABLE issue_details ADD COLUMN content TEXT;
    -- Filters that are saved in Jira.
    CREATE TABLE filters (
        account TEXT NOT NULL,
        id TEXT NOT NULL,
        name TEXT NOT NULL,
        is_chosen INTEGER NOT NULL DEFAULT 0,
        PRIMARY KEY (account, id)
    ) STRICT;
    -- Filters that are saved in Fettle: a list with what the user filters, sorts and groups by.
    CREATE TABLE views (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        account TEXT NOT NULL,
        name TEXT NOT NULL,
        view TEXT NOT NULL
    ) STRICT;
    -- Everything else that belongs to the user and not to Jira, such as an unfinished new issue.
    CREATE TABLE settings (
        account TEXT NOT NULL,
        name TEXT NOT NULL,
        value TEXT NOT NULL,
        PRIMARY KEY (account, name)
    ) STRICT",
    // The next sync loads everything again, this time with the pictures.
    "CREATE TABLE pictures (
        person_id TEXT PRIMARY KEY,
        address TEXT NOT NULL
    ) STRICT;
    UPDATE sync SET fully_synced_ms = 0",
    // NULL until Jira has sent them.
    "ALTER TABLE projects ADD COLUMN statuses TEXT",
    // What others have done. The ID is only unique within an account.
    "CREATE TABLE events (
        account TEXT NOT NULL,
        id TEXT NOT NULL,
        issue_id TEXT NOT NULL,
        created_ms INTEGER NOT NULL,
        is_read INTEGER NOT NULL,
        event TEXT NOT NULL,
        PRIMARY KEY (account, id)
    ) STRICT",
    // The old counter also marked a possible delivery before the first write.
    "ALTER TABLE changes ADD COLUMN may_have_arrived INTEGER NOT NULL DEFAULT 0;
    UPDATE changes SET may_have_arrived = 1, attempts = attempts - 1 WHERE attempts > 0",
    // The saved forms do not say whether the user can change the reporter. Fettle asks again.
    "DELETE FROM choices WHERE what LIKE 'edit form %';
    UPDATE issue_details SET content = json_remove(content, '$.form')
    WHERE content ->> '$.form' IS NOT NULL",
    // NULL without swimlanes, and until the next sync has loaded them.
    "ALTER TABLE boards ADD COLUMN swimlanes TEXT",
    // The saved comments do not say what they reply to. The next sync loads the issues of the user
    // again, and after that, opening any other one does.
    "UPDATE sync SET fully_synced_ms = 0",
    "CREATE TABLE releases (
        id TEXT PRIMARY KEY,
        project_id TEXT NOT NULL,
        position INTEGER NOT NULL,
        release TEXT NOT NULL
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
    #[error("The copy of the local database could not be removed: {0}")]
    Copy(io::Error),
    #[error("This issue is no longer saved in Fettle.")]
    UnknownIssue,
    #[cfg(debug_assertions)]
    #[error("The demo can only keep attachments up to 500 MB.")]
    DemoFileTooLarge,
    #[error("This filter does not exist any more.")]
    UnknownView,
    #[error("This project is no longer in Jira.")]
    UnknownProject,
    #[error("Fettle has already sent a new issue and does not know yet whether Jira has it.")]
    AlreadyCreating,
    #[error("Another change to this text is still waiting to be sent. Jira has to get it first.")]
    TextWaiting,
    #[error("Jira does not let you flag this issue.")]
    NoFlag,
    #[error("Nothing has been loaded from Jira yet.")]
    NoAccount,
    #[error("The list of accounts could not be used: {0}")]
    List(io::Error),
    #[error("Fettle does not know this Jira account. Log in to it first.")]
    UnknownAccount,
    #[error(
        "An older version of Fettle has used the local database of this Jira account for another \
         one. To be safe, Fettle sends nothing from it."
    )]
    TakenDatabase,
    #[error("This belongs to another Jira account.")]
    OtherAccount,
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

/// What is different in the database, so that the window reloads only that.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize)]
pub struct Changed {
    /// The IDs of issues that are new, different, or no longer saved.
    pub issues: BTreeSet<String>,
    /// Lists with other issues, another state, or one of the changed issues.
    pub lists: BTreeSet<ListId>,
    /// Whether the projects, boards, releases, filters or fields to choose from are different.
    pub projects: bool,
}

impl Changed {
    /// A list with other issues or another state.
    pub(crate) fn list(id: &ListId) -> Self {
        Self {
            lists: BTreeSet::from([id.clone()]),
            ..Default::default()
        }
    }

    /// One changed issue and the lists that show it.
    fn issue(db: &Connection, id: &str) -> Result<Self, StoreError> {
        let mut changed = Self {
            issues: BTreeSet::from([id.to_owned()]),
            ..Default::default()
        };
        changed.add_lists(db)?;
        Ok(changed)
    }

    /// Adds the lists that contain one of the changed issues.
    fn add_lists(&mut self, db: &Connection) -> Result<(), StoreError> {
        if self.issues.is_empty() {
            return Ok(());
        }
        // Mine considers every issue with a pending change. A new assignee can move it
        // into or out of the list even without a list_issues row.
        let mut query = db.prepare(
            // The other order would read the issues of every list.
            "SELECT name FROM lists WHERE EXISTS (
                SELECT 1 FROM json_each(?1) CROSS JOIN list_issues
                ON list_id = lists.id AND issue_id = value
            )
            UNION ALL SELECT ?2 WHERE EXISTS (
                SELECT 1 FROM changes JOIN sync USING (account)
                WHERE rejection IS NULL AND issue_id IN (SELECT value FROM json_each(?1))
            )",
        )?;
        let mut rows = query.query([json(&self.issues), json(&ListId::Mine)])?;
        while let Some(row) = rows.next()? {
            self.lists.insert(read_json(row, "name")?);
        }
        Ok(())
    }

    pub fn extend(&mut self, other: Self) {
        self.issues.extend(other.issues);
        self.lists.extend(other.lists);
        self.projects |= other.projects;
    }

    pub fn is_empty(&self) -> bool {
        self.issues.is_empty() && self.lists.is_empty() && !self.projects
    }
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

impl SyncState {
    /// The time of the last successful sync, also from an earlier start of the app.
    pub fn last_sync(&self) -> Option<Timestamp> {
        Some(self.synced).filter(|synced| *synced != NEVER)
    }
}

/// Stands for a sync that has not happened yet.
const NEVER: Timestamp = Timestamp::UNIX_EPOCH;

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

    /// Runs queries that only read, unless another account is saved than this one. Another process can
    /// switch it at any time, so all of them share one transaction. Before the first login, the
    /// account is empty and nothing is saved.
    pub fn read_for<T>(
        &self,
        account: &str,
        queries: impl FnOnce(&Self) -> Result<T, StoreError>,
    ) -> Result<T, StoreError> {
        let transaction = self.db.unchecked_transaction()?;
        let state = expect_account(&transaction, account);
        if !(account.is_empty() && matches!(state, Err(StoreError::NoAccount))) {
            state?;
        }
        let result = queries(self)?;
        transaction.commit()?;
        Ok(result)
    }

    /// Like `read_for`, for queries that change something. If one of them fails, nothing changes.
    pub fn write_for<T>(
        &mut self,
        account: &str,
        queries: impl FnOnce(&mut Self) -> Result<T, StoreError>,
    ) -> Result<T, StoreError> {
        // The queries need all of the store, which a `Transaction` would borrow.
        self.db.execute_batch("BEGIN IMMEDIATE")?;
        let OpenWrite(store) = &mut OpenWrite(self);
        expect_account(&store.db, account)?;
        let result = queries(store)?;
        store.db.execute_batch("COMMIT")?;
        Ok(result)
    }

    /// Takes the write lock first, so that nothing changes between reading and writing. Without it,
    /// SQLite also gives up at once when the sync and the window write at the same time.
    fn write(&mut self) -> rusqlite::Result<Write<'_>> {
        Ok(if self.db.is_autocommit() {
            let behavior = TransactionBehavior::Immediate;
            Write::Alone(self.db.transaction_with_behavior(behavior)?)
        } else {
            Write::Within(self.db.savepoint()?)
        })
    }

    /// For several queries that have to agree, whatever another process writes meanwhile.
    fn snapshot(&self) -> rusqlite::Result<Snapshot<'_>> {
        let is_alone = self.db.is_autocommit();
        Ok(Snapshot {
            _transaction: is_alone
                .then(|| self.db.unchecked_transaction())
                .transpose()?,
            db: &self.db,
        })
    }

    /// Applies what a sync found.
    pub fn apply(&mut self, update: &Update) -> Result<Changed, StoreError> {
        let transaction = self.write()?;
        let account = &update.state.account;
        let mut changed = Changed::default();
        if sync_state(&transaction)?.is_some_and(|state| state.account != *account) {
            changed = forget_jira(&transaction)?;
        }
        changed
            .issues
            .extend(save_all(&transaction, &update.issues)?);
        let state = ListState {
            synced: Some(update.state.synced),
            ..Default::default()
        };
        for (list, ids) in [
            (ListId::Mine, &update.mine),
            (ListId::Sprint, &update.in_sprint),
        ] {
            let has_other_issues = set_list(&transaction, &list, ids)?;
            if set_list_state(&transaction, &list, &state)? || has_other_issues {
                changed.lists.insert(list);
            }
        }
        changed
            .issues
            .extend(remove_unused_issues(&transaction, account)?);
        save_sync_state(&transaction, &update.state)?;
        changed.add_lists(&transaction)?;
        if update.state.synced == update.state.fully_synced {
            transaction.execute("DELETE FROM people", [])?;
            // A new field or right does not count as an update of an issue. Opening it asks again.
            transaction.execute(
                "UPDATE issue_details SET content = json_remove(content, '$.form')
                 WHERE content ->> '$.form' IS NOT NULL",
                [],
            )?;
        }
        transaction.commit()?;
        Ok(changed)
    }

    /// `None` before the first sync.
    pub fn sync_state(&self) -> Result<Option<SyncState>, StoreError> {
        sync_state(&self.db)
    }

    /// The time of the last successful sync, also from an earlier start of the app.
    pub fn last_sync(&self) -> Result<Option<Timestamp>, StoreError> {
        Ok(self.sync_state()?.and_then(|state| state.last_sync()))
    }

    /// Makes this the account that Fettle works with. What the user has made with it is there at
    /// once, the first sync loads the rest. Returns the other account that this has left.
    pub(crate) fn enter_account(
        &mut self,
        account: &str,
        site: &str,
        user: &Person,
    ) -> Result<Option<String>, StoreError> {
        let transaction = self.write()?;
        let saved = sync_state(&transaction)?.map(|state| state.account);
        if saved.as_deref() != Some(account) {
            forget_jira(&transaction)?;
            let state = SyncState {
                account: account.to_owned(),
                site: site.to_owned(),
                user: user.clone(),
                synced: NEVER,
                fully_synced: NEVER,
            };
            save_sync_state(&transaction, &state)?;
        }
        transaction.commit()?;
        Ok(saved.filter(|saved| saved != account))
    }

    /// Clears everything that was loaded from Jira. What the user has made stays for when they
    /// log in to this account again. Returns which one it was.
    pub(crate) fn leave_account(&mut self) -> Result<Option<String>, StoreError> {
        let transaction = self.write()?;
        let saved = sync_state(&transaction)?.map(|state| state.account);
        forget_jira(&transaction)?;
        // They contain what others have written.
        inbox::forget_inbox(&transaction)?;
        transaction.execute("DELETE FROM sync", [])?;
        transaction.commit()?;
        Ok(saved)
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
}

/// A transaction of `write_for`, which ends with it even if a query fails or panics.
struct OpenWrite<'a>(&'a mut Store);

impl Drop for OpenWrite<'_> {
    fn drop(&mut self) {
        let Self(Store { db }) = self;
        if !db.is_autocommit() {
            // If this fails, SQLite has already done it.
            let _ = db.execute_batch("ROLLBACK");
        }
    }
}

/// What a query writes, alone or as a part of `write_for`. Without `commit`, nothing of it stays.
enum Write<'a> {
    Alone(Transaction<'a>),
    Within(Savepoint<'a>),
}

impl Write<'_> {
    fn commit(self) -> rusqlite::Result<()> {
        match self {
            Self::Alone(transaction) => transaction.commit(),
            Self::Within(savepoint) => savepoint.commit(),
        }
    }
}

impl Deref for Write<'_> {
    type Target = Connection;

    fn deref(&self) -> &Connection {
        match self {
            Self::Alone(transaction) => transaction,
            Self::Within(savepoint) => savepoint,
        }
    }
}

struct Snapshot<'a> {
    /// Missing within `read_for` and `write_for`, which have one already.
    _transaction: Option<Transaction<'a>>,
    db: &'a Connection,
}

impl Deref for Snapshot<'_> {
    type Target = Connection;

    fn deref(&self) -> &Connection {
        self.db
    }
}

fn all_lists(db: &Connection) -> Result<BTreeSet<ListId>, StoreError> {
    let lists = db
        .prepare("SELECT name FROM lists")?
        .query_map([], |row| read_json(row, "name"))?
        .collect::<Result<_, _>>()?;
    Ok(lists)
}

/// Clears what was loaded with another account, because two sites can use the same issue IDs. The
/// user's changes, drafts, filters and chosen projects stay for when they return.
fn forget_jira(db: &Connection) -> Result<Changed, StoreError> {
    let changed = Changed {
        issues: read_ids(db, "SELECT id FROM issues", [])?,
        lists: all_lists(db)?,
        projects: true,
    };
    for table in [
        "list_issues",
        "lists",
        "people",
        "pictures",
        "boards",
        "releases",
        "choices",
        "issues",
    ] {
        db.execute(&format!("DELETE FROM {table}"), [])?;
    }
    delete_copy(db)?;
    Ok(changed)
}

fn choice<T: DeserializeOwned>(db: &Connection, what: &str) -> Result<Option<T>, StoreError> {
    let choice = db
        .query_row(
            "SELECT choices FROM choices WHERE what = ?1",
            [what],
            |row| read_json(row, "choices"),
        )
        .optional()?;
    Ok(choice)
}

fn save_choices(db: &Connection, what: &str, choices: &impl Serialize) -> Result<(), StoreError> {
    db.execute(
        "INSERT INTO choices (what, choices) VALUES (?1, ?2)
         ON CONFLICT (what) DO UPDATE SET choices = excluded.choices
         WHERE choices.choices != excluded.choices",
        [what, &json(choices)],
    )?;
    Ok(())
}

/// Reads a query with one column.
fn setting<T: DeserializeOwned>(
    db: &Connection,
    account: &str,
    name: &str,
) -> Result<Option<T>, StoreError> {
    let value = db
        .query_row(
            "SELECT value FROM settings WHERE account = ?1 AND name = ?2",
            [account, name],
            |row| read_json(row, "value"),
        )
        .optional()?;
    Ok(value)
}

fn save_setting(
    db: &Connection,
    account: &str,
    name: &str,
    value: &impl Serialize,
) -> Result<(), StoreError> {
    db.execute(
        "INSERT OR REPLACE INTO settings (account, name, value) VALUES (?1, ?2, ?3)",
        [account, name, &json(value)],
    )?;
    Ok(())
}

fn read_ids<C: FromIterator<String>>(
    db: &Connection,
    sql: &str,
    params: impl Params,
) -> Result<C, StoreError> {
    let ids = db
        .prepare(sql)?
        .query_map(params, |row| row.get(0))?
        .collect::<Result<_, _>>()?;
    Ok(ids)
}

fn save_sync_state(db: &Connection, state: &SyncState) -> Result<(), StoreError> {
    pictures::save_pictures(db, [&state.user])?;
    db.execute(
        "INSERT OR REPLACE INTO sync (id, account, site, user, synced_ms, fully_synced_ms)
         VALUES (1, ?1, ?2, ?3, ?4, ?5)",
        params![
            state.account,
            state.site,
            json(&state.user),
            state.synced.as_millisecond(),
            state.fully_synced.as_millisecond(),
        ],
    )?;
    Ok(())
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
    // Another process or thread can have upgraded it while this one waited for the lock.
    if version > 0 && !pending.is_empty() {
        copy_database(&transaction)?;
    }
    for migration in pending {
        transaction.execute_batch(migration)?;
    }
    transaction.pragma_update(None, "user_version", migrations.len() as u32)?;
    Ok(transaction.commit()?)
}

/// Keeps the database as it is, for going back to the version of Fettle that made it. Whoever
/// calls this holds the write lock, so that only one process does it.
fn copy_database(db: &Connection) -> Result<(), StoreError> {
    let Some(path) = db.path().filter(|path| !path.is_empty()) else {
        return Ok(());
    };
    delete_copy(db)?;
    // SQLite cannot copy within a transaction, but another connection can still read.
    Connection::open(path)?.execute("VACUUM INTO ?1", [copy_path(path).to_string_lossy()])?;
    Ok(())
}

fn delete_copy(db: &Connection) -> Result<(), StoreError> {
    match fs::remove_file(copy_path(db.path().unwrap_or_default())) {
        Err(error) if error.kind() != io::ErrorKind::NotFound => Err(StoreError::Copy(error)),
        _ => Ok(()),
    }
}

fn copy_path(database: &str) -> PathBuf {
    Path::new(database).with_extension("before-update.db")
}

fn user_version(db: &Connection) -> rusqlite::Result<u32> {
    db.pragma_query_value(None, "user_version", |row| row.get(0))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::change::Edit;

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

        assert_eq!(user_version(&db).unwrap(), 1);
        let text: String = db
            .query_row("SELECT text FROM notes", [], |row| row.get(0))
            .unwrap();
        assert_eq!(text, "keep me");
        assert!(db.prepare("SELECT pinned FROM notes").is_err());
        migrate(&mut db, &[V1, V2]).unwrap();
        let pinned: i64 = db
            .query_row("SELECT pinned FROM notes", [], |row| row.get(0))
            .unwrap();
        assert_eq!(pinned, 0);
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

    fn version_4() -> (tempfile::TempDir, std::path::PathBuf) {
        let folder = tempfile::TempDir::new().unwrap();
        let path = folder.path().join("fettle.db");
        let mut db = Connection::open(&path).unwrap();
        migrate(&mut db, &MIGRATIONS[..4]).unwrap();
        db.execute_batch(V4_DATA).unwrap();
        (folder, path)
    }

    #[test]
    fn upgrading_keeps_a_copy_that_the_older_version_can_open() {
        let (_folder, path) = version_4();
        let copy = path.with_file_name("fettle.before-update.db");

        let mut store = Store::open(&path).unwrap();

        let mut old = Connection::open(&copy).unwrap();
        migrate(&mut old, &MIGRATIONS[..4]).unwrap();
        let count = |table: &str| -> i64 {
            old.query_row(&format!("SELECT count(*) FROM {table}"), [], |row| {
                row.get(0)
            })
            .unwrap()
        };
        assert_eq!((count("issues"), count("changes")), (2, 2));
        // Windows cannot replace a file that is still open.
        drop(old);

        // Only an upgrade replaces it.
        let kept = fs::read(&copy).unwrap();
        Store::open(&path).unwrap();
        assert_eq!(fs::read(&copy).unwrap(), kept);
        let mut db = Connection::open(&path).unwrap();
        let next = [MIGRATIONS, &["CREATE TABLE later (id INTEGER)"]].concat();
        migrate(&mut db, &next).unwrap();
        let version = user_version(&Connection::open(&copy).unwrap()).unwrap();
        assert_eq!(version as usize, MIGRATIONS.len());

        // It contains issues, which must not stay after logging out.
        store.leave_account().unwrap();
        assert!(!copy.exists());
    }

    #[test]
    fn opening_the_database_twice_at_once_keeps_the_copy_of_the_older_version() {
        for _ in 0..20 {
            let (_folder, path) = version_4();
            // Like every database that Fettle has opened before.
            Connection::open(&path)
                .unwrap()
                .pragma_update(None, "journal_mode", "WAL")
                .unwrap();
            let start = std::sync::Barrier::new(2);
            std::thread::scope(|scope| {
                for _ in 0..2 {
                    scope.spawn(|| {
                        start.wait();
                        Store::open(&path).unwrap();
                    });
                }
            });
            let copy = Connection::open(path.with_extension("before-update.db")).unwrap();
            assert_eq!(user_version(&copy).unwrap(), 4);
        }
    }

    #[test]
    fn a_new_database_needs_no_copy() {
        let folder = tempfile::TempDir::new().unwrap();
        Store::open(&folder.path().join("fettle.db")).unwrap();
        assert!(!folder.path().join("fettle.before-update.db").exists());
    }

    #[test]
    fn upgrading_asks_again_what_the_user_can_change() {
        let (_folder, path) = version_4();
        let mut db = Connection::open(&path).unwrap();
        migrate(&mut db, &MIGRATIONS[..10]).unwrap();
        db.execute_batch(
            r#"INSERT INTO choices VALUES ('edit form 1 2', '{}'), ('labels', '[]');
            UPDATE issue_details SET content = '{"fields":[],"form":{"fields":[],"canEdit":true}}'
            WHERE issue_id = '1';"#,
        )
        .unwrap();

        let store = Store::open(&path).unwrap();

        let content = store.issue("1").unwrap().unwrap().content.unwrap();
        assert_eq!((content.fields, content.form), (Some(Vec::new()), None));
        let mut left = db.prepare("SELECT what FROM choices").unwrap();
        let left: Vec<String> = left
            .query_map([], |row| row.get(0))
            .unwrap()
            .collect::<Result<_, _>>()
            .unwrap();
        assert_eq!(left, ["labels"]);
    }

    #[test]
    fn upgrading_preserves_uncertain_delivery_across_restarts() {
        for (version, attempts) in [(4, 1), (9, 3)] {
            let (_folder, path) = version_4();
            let mut db = Connection::open(&path).unwrap();
            let previous = &MIGRATIONS[..version];
            migrate(&mut db, previous).unwrap();
            db.execute(
                "UPDATE changes SET rejection = NULL, attempts = ?1 WHERE id = 2",
                [attempts],
            )
            .unwrap();
            db.execute("DELETE FROM changes WHERE id = 1", []).unwrap();
            for _ in 0..2 {
                let store = Store::open(&path).unwrap();
                let pending = store
                    .next_change("me example", &Default::default())
                    .unwrap()
                    .unwrap();
                assert!(pending.may_have_arrived);
                assert_eq!(pending.attempts, attempts - 1);
                assert_eq!(pending.edit, Edit::Comment("Green tea".into()));
            }
            assert!(matches!(
                migrate(&mut db, previous),
                Err(StoreError::TooNew)
            ));
        }
    }

    #[test]
    fn a_failed_preflight_does_not_count_against_a_replacement() {
        let (_folder, path) = version_4();
        let mut store = Store::open(&path).unwrap();
        let original = store
            .next_change("me example", &Default::default())
            .unwrap()
            .unwrap();
        let mut status = store.issue("1").unwrap().unwrap().issue.status;
        status.id = "3".into();
        store
            .change("1", crate::change::Edit::Status(status.into()))
            .unwrap();
        let latest = store
            .next_change("me example", &Default::default())
            .unwrap()
            .unwrap();
        assert_eq!(latest.id, original.id);
        assert_ne!(latest.revision, original.revision);

        store.count_failure(&original).unwrap();
        assert_eq!(
            store
                .next_change("me example", &Default::default())
                .unwrap()
                .unwrap(),
            latest
        );
        store.count_failure(&latest).unwrap();
        assert_eq!(
            store
                .next_change("me example", &Default::default())
                .unwrap()
                .unwrap()
                .attempts,
            1
        );
    }

    #[test]
    fn stale_discard_leaves_the_other_accounts_rejection_alone() {
        let (_folder, path) = version_4();
        let mut store = Store::open(&path).unwrap();
        let db = Connection::open(&path).unwrap();
        db.execute("UPDATE sync SET account = 'work'", []).unwrap();
        store.discard_change(2).unwrap();
        db.execute("UPDATE sync SET account = 'me example'", [])
            .unwrap();
        assert_eq!(store.changes().unwrap().rejected.len(), 1);
        store.discard_change(2).unwrap();
        assert!(store.changes().unwrap().rejected.is_empty());
    }

    #[test]
    fn version_4_keeps_its_issues_and_unsent_changes_without_a_connection() {
        let (_folder, path) = version_4();
        let mut store = Store::open(&path).unwrap();

        let mine = store.list(&ListId::Mine).unwrap();
        assert_eq!(
            mine.state.synced.unwrap().as_millisecond(),
            1_798_365_600_000
        );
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
        assert_eq!(
            details.description,
            Some(serde_json::json!({ "type": "doc", "content": [] }))
        );
        assert_eq!(store.issue("2").unwrap().unwrap().issue.priority, None);

        // The next sync loads everything, and both changes can still be sent.
        let state = store.sync_state().unwrap().unwrap();
        assert_eq!(state.fully_synced, Timestamp::UNIX_EPOCH);
        let changes = store.changes().unwrap();
        assert_eq!((changes.waiting, changes.rejected.len()), (1, 1));
        store.retry_change(2).unwrap();
        let change = store
            .next_change("me example", &Default::default())
            .unwrap()
            .unwrap();
        assert_eq!(change.id, 1);
        assert!(store.begin_attempt(&change).unwrap());
        store
            .settle(&change, queue::Outcome::Applied(None))
            .unwrap();
        assert_eq!(store.changes().unwrap().waiting, 1);
        let remaining = store
            .next_change("me example", &Default::default())
            .unwrap()
            .unwrap();
        assert_eq!(remaining.id, 2);
        assert_eq!(remaining.edit, Edit::Comment("Green tea".into()));
    }
}
