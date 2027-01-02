//! A vault in memory, so that no test touches the Keychain.

use std::{
    collections::BTreeMap,
    path::Path,
    sync::{Arc, Mutex},
};

use fettle_core::{
    accounts::Accounts,
    credentials::{CredentialsError, Vault},
    logins::Logins,
};

/// Clones share their entries, like two processes on one computer.
#[derive(Clone, Default)]
pub struct TestVault {
    pub entries: Arc<Mutex<BTreeMap<String, Vec<u8>>>>,
    /// Like on a Mac.
    pub has_one_entry: bool,
    /// The entry that the system does not let Fettle read.
    pub unreadable: Option<String>,
    /// How many bytes an entry can have.
    pub room: Option<usize>,
}

impl Vault for TestVault {
    fn has_one_entry(&self) -> bool {
        self.has_one_entry
    }

    fn load(&self, entry: &str) -> Result<Option<Vec<u8>>, CredentialsError> {
        if self.unreadable.as_deref() == Some(entry) {
            // Stands for an error of the system, which tests cannot make.
            return Err(CredentialsError::IncompleteEnvironment);
        }
        let secret = self.entries.lock().unwrap().get(entry).cloned();
        // Enough time for another process to save something else.
        std::thread::sleep(std::time::Duration::from_millis(2));
        Ok(secret)
    }

    fn save(&self, entry: &str, secret: &[u8]) -> Result<(), CredentialsError> {
        if self.room.is_some_and(|room| secret.len() > room) {
            return Err(CredentialsError::TooLong);
        }
        let mut entries = self.entries.lock().unwrap();
        entries.insert(entry.into(), secret.into());
        Ok(())
    }

    fn clear(&self, entry: &str) -> Result<(), CredentialsError> {
        self.entries.lock().unwrap().remove(entry);
        Ok(())
    }
}

/// The logins for the databases in this folder.
pub fn logins(folder: &Path, vault: &TestVault) -> Logins<TestVault> {
    let accounts = Accounts::new(folder, "fettle", "accounts");
    Logins::new(vault.clone(), accounts)
}
