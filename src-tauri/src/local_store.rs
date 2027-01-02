//! The saved data for the commands. They only get it for the account that they name.

use std::{
    panic::{AssertUnwindSafe, catch_unwind},
    sync::Mutex,
};

use fettle_core::{
    log,
    store::{Store, StoreError, SyncState},
};

use crate::{UNEXPECTED, open_store};

/// The database, opened on first use so that the window can show why opening it failed.
#[derive(Default)]
pub struct LocalStore(Mutex<Option<Store>>);

impl LocalStore {
    /// Whose data is saved. Nothing else is there without saying for which account.
    pub fn state(&self) -> Result<Option<SyncState>, String> {
        self.with(|store| store.sync_state())
    }

    /// Reads what is saved for this account. Fails when that is another one by now.
    pub fn read<T>(
        &self,
        account: &str,
        queries: impl FnOnce(&Store) -> Result<T, StoreError>,
    ) -> Result<T, String> {
        self.with(|store| store.read_for(account, queries))
    }

    /// Changes what is saved for this account, or nothing when that is another one by now.
    pub fn write<T>(
        &self,
        account: &str,
        queries: impl FnOnce(&mut Store) -> Result<T, StoreError>,
    ) -> Result<T, String> {
        self.with(|store| store.write_for(account, queries))
    }

    /// For what the user has made with this account, like their drafts. It stays saved for it, also
    /// when another one is there by now. That is why the query has to name the account itself.
    pub fn own<T>(
        &self,
        account: &str,
        query: impl FnOnce(&mut Store, &str) -> Result<T, StoreError>,
    ) -> Result<T, String> {
        self.with(|store| query(store, account))
    }

    /// Only for the others. A command has to say whose data it wants.
    fn with<T>(
        &self,
        query: impl FnOnce(&mut Store) -> Result<T, StoreError>,
    ) -> Result<T, String> {
        let mut slot = self.0.lock().expect("a query cannot panic with it");
        let work = || {
            let store = match &mut *slot {
                Some(store) => store,
                empty => empty.insert(open_store()?),
            };
            query(store)
        };
        // Otherwise, the lock would refuse every later query. An open transaction is rolled back.
        match catch_unwind(AssertUnwindSafe(work)) {
            Ok(result) => result
                .inspect_err(|error| log::failed("A query", error))
                .map_err(|error| error.to_string()),
            Err(_) => Err(UNEXPECTED.to_owned()),
        }
    }
}

#[cfg(test)]
impl From<Store> for LocalStore {
    fn from(store: Store) -> Self {
        Self(Mutex::new(Some(store)))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_query_that_panics_does_not_stop_the_next_ones() {
        let folder = tempfile::tempdir().unwrap();
        let store = Store::open(&folder.path().join("test.db")).unwrap();
        let store = LocalStore::from(store);

        let result = store.read("", |_| -> Result<(), _> { panic!("a query fails") });
        assert_eq!(result, Err(UNEXPECTED.to_owned()));
        assert_eq!(store.state(), Ok(None));
    }
}
