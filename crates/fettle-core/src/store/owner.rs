//! Whose database a file is.

use std::path::Path;

use rusqlite::{Connection, OpenFlags, OptionalExtension};
use serde::{Deserialize, Serialize};

use super::{
    MIGRATIONS, Store, StoreError, SyncState, read_json, save_setting, sync_state, user_version,
};
use crate::issue::Person;

/// In `settings`, and never in `fettle.db`. An older Fettle can give that one to another account.
const OWNER: &str = "owner";

/// An account, in the words of a database.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Owner {
    /// The name of the account, as in `SyncState`.
    pub account: String,
    /// The address of the Jira site.
    pub site: String,
    pub user: Person,
}

impl From<SyncState> for Owner {
    fn from(state: SyncState) -> Self {
        Self {
            account: state.account,
            site: state.site,
            user: state.user,
        }
    }
}

/// What a database says about its account.
#[derive(Debug, Default)]
pub(crate) struct Claims {
    /// Whose issues it has now. None after logging out.
    pub in_use: Option<Owner>,
    /// Whose database it stays, also after logging out.
    pub owner: Option<Owner>,
}

impl Store {
    pub(crate) fn save_owner(&self, owner: &Owner) -> Result<(), StoreError> {
        save_setting(&self.db, &owner.account, OWNER, owner)
    }

    /// Whose database it stays. None for `fettle.db`.
    pub(crate) fn owner(&self) -> Result<Option<Owner>, StoreError> {
        owner(&self.db)
    }
}

/// Reads a database without creating or upgrading it. None if there is no such file.
pub(crate) fn read_claims(path: &Path) -> Result<Option<Claims>, StoreError> {
    if !path.try_exists().map_err(StoreError::List)? {
        return Ok(None);
    }
    // Without the permission to write, SQLite could not clean up after itself.
    let flags = OpenFlags::SQLITE_OPEN_READ_WRITE | OpenFlags::SQLITE_OPEN_NO_MUTEX;
    let db = Connection::open_with_flags(path, flags)?;
    let snapshot = db.unchecked_transaction()?;
    let version = user_version(&snapshot)? as usize;
    if version > MIGRATIONS.len() {
        return Err(StoreError::TooNew);
    }
    let mut claims = Claims::default();
    // Version 4 has the first `sync` with a site, and version 6 the first `settings`.
    if version >= 4 {
        claims.in_use = sync_state(&snapshot)?.map(Owner::from);
    }
    if version >= 6 {
        claims.owner = owner(&snapshot)?;
    }
    Ok(Some(claims))
}

fn owner(db: &Connection) -> Result<Option<Owner>, StoreError> {
    let owner = db
        .query_row(
            "SELECT value FROM settings WHERE name = ?1",
            [OWNER],
            |row| read_json(row, "value"),
        )
        .optional()?;
    Ok(owner)
}
