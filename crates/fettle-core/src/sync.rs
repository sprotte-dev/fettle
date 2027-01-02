use std::{
    collections::HashMap,
    fs::File,
    io, mem,
    path::Path,
    time::{self, Duration},
};

use jiff::Timestamp;
use tokio::{task::spawn_blocking, time::Instant};

use self::{lists::Lists, lookup::Login};
use crate::{
    accounts::Accounts,
    credentials::{Credentials, CredentialsError, Vault},
    inbox::Alert,
    jira::{JiraClient, JiraError},
    logins::Logins,
    store::{Changed, Store, StoreError},
};

pub mod account;
pub mod create;
pub mod files;
mod inbox;
mod lists;
mod load;
pub mod lookup;
pub mod releases;
mod send;

pub const SYNC_INTERVAL: Duration = Duration::from_secs(60);
pub const LONGEST_WAIT: Duration = Duration::from_secs(15 * 60);
/// Without a connection there is no server to spare, and changes should leave soon after it is back.
const OFFLINE_WAIT: Duration = Duration::from_secs(15);

#[derive(Debug, thiserror::Error)]
pub enum SyncError {
    #[error("The Jira login changed in another Fettle process. Reload the login before syncing.")]
    LoginChanged,
    #[error(transparent)]
    Credentials(#[from] CredentialsError),
    #[error(transparent)]
    Jira(#[from] JiraError),
    #[error(transparent)]
    Store(#[from] StoreError),
}

/// Gets the account that the change is about.
type Tell = dyn Fn(&str, Changed) + Send + Sync;

/// Keeps the saved issues in step with Jira, in both directions.
pub struct Syncer {
    jira: JiraClient,
    /// Whose data was saved when we loaded the login or last applied a sync.
    saved_account: Option<String>,
    left_account: Option<String>,
    /// None if the database is not one of several.
    accounts: Option<Accounts>,
    store: Store,
    changed: Changed,
    /// Hears what is different while more changes still have to be sent.
    on_progress: Option<Box<Tell>>,
    alerts: Vec<Alert>,
    lists: Lists,
    /// Issues whose changes have failed, and when they can be tried again. A restart forgets it.
    held: HashMap<String, Instant>,
    /// When to look for issues that are not saved although a change or draft needs them.
    restore_at: Option<Instant>,
    /// The outer `None` means that Jira has not been asked yet.
    sprint_field: Option<Option<String>>,
    /// The version of every issue whose older comments the inbox has read, by ID.
    older_comments_read: HashMap<String, Timestamp>,
}

impl Syncer {
    /// Read the login and the saved account together, even if another process is logging in.
    /// The Keychain and the sync lock can both block. `database` is the one that is shown. A login
    /// from the environment takes precedence over the saved one.
    pub fn from_saved(
        database: &Path,
        logins: &Logins<impl Vault>,
        environment: Option<Credentials>,
    ) -> Result<(Credentials, Self), SyncError> {
        let store = Store::open(database)?;
        let _lock = store.lock_sync()().map_err(StoreError::from)?;
        // Until now, an older Fettle could still put an account into it that has another database.
        if logins.accounts().shown_database()? != database {
            return Err(SyncError::LoginChanged);
        }
        let credentials = match environment {
            Some(credentials) => credentials,
            None => {
                let place = account::login_place(&store)?;
                logins.load()?.take(&place)?.credentials
            }
        };
        let mut syncer = Self::new(&credentials, store)?;
        syncer.accounts = Some(logins.accounts().clone());
        Ok((credentials, syncer))
    }

    pub fn new(credentials: &Credentials, store: Store) -> Result<Self, SyncError> {
        Ok(Self {
            jira: JiraClient::new(credentials)?,
            saved_account: store.sync_state()?.map(|state| state.account),
            left_account: None,
            accounts: None,
            store,
            changed: Changed::default(),
            on_progress: None,
            alerts: Vec::new(),
            lists: Lists::default(),
            held: HashMap::new(),
            restore_at: Some(Instant::now()),
            sprint_field: None,
            older_comments_read: HashMap::new(),
        })
    }

    /// Sends the user's changes and then loads those of others. A failed load leaves the previous
    /// inbound snapshot in place. Changes already sent can still appear in `take_changed`.
    ///
    /// A change that does not get through is no error of the sync. It stays in the queue, see
    /// `next_attempt`.
    pub async fn sync(&mut self) -> Result<(), SyncError> {
        let _lock = wait_for(self.store.lock_sync()).await?;
        let saved = self.check_saved_account()?;
        let user = self.jira.current_user().await?;
        let account = account::name(&user, &self.jira);
        if saved.as_ref() != Some(&account) {
            self.check_owner(&account)?;
        }
        // Two processes may have started with an empty database. The first one to sync
        // chose the account, so the second one may only continue with that same login.
        if self.saved_account.is_none() && saved.is_some_and(|id| id != account) {
            self.lists = Lists::default();
            return Err(SyncError::LoginChanged);
        }
        self.lists.set_account(&account);
        let failures = self.send_changes(&account, &user.id).await?;
        let loaded = self.load_changes(account, user).await;
        if loaded.is_err() {
            self.end_waiting(&failures);
        }
        loaded?;
        self.saved_account.clone_from(&self.lists.account);
        self.count_failures(failures)
    }

    /// Once the account is known, check it under the sync lock before contacting Jira.
    fn check_saved_account(&mut self) -> Result<Option<String>, SyncError> {
        let saved = self.store.sync_state()?.map(|state| state.account);
        if self.saved_account.is_some() && saved != self.saved_account {
            self.lists = Lists::default();
            return Err(SyncError::LoginChanged);
        }
        Ok(saved)
    }

    /// A login from the environment or from before a crash can be for another account. A numbered
    /// database never gets one, and `fettle.db` none that has a numbered one.
    fn check_owner(&self, account: &str) -> Result<(), StoreError> {
        let is_wrong = match (self.store.owner()?, &self.accounts) {
            (Some(owner), _) => owner.account != account,
            (None, Some(accounts)) => accounts.has_numbered(account)?,
            (None, None) => false,
        };
        if is_wrong {
            return Err(StoreError::OtherAccount);
        }
        Ok(())
    }

    /// The Jira client and the account it belongs to, for requests that cannot wait for the sync.
    /// `None` until Jira has said whose login this is.
    pub fn login(&self) -> Option<Login> {
        let account = self.lists.account.clone()?;
        Some(Login {
            jira: self.jira.clone(),
            account,
        })
    }

    /// Whose data is saved, as far as this sync knows. Everything in `take_changed` is about this
    /// account. `None` before the first sync.
    pub fn saved_account(&self) -> Option<&str> {
        self.saved_account.as_deref()
    }

    /// When the first of the changes that did not get through can be tried again.
    pub fn next_attempt(&self) -> Option<time::Instant> {
        self.held.values().min().map(|until| until.into_std())
    }

    /// What is different since the last call, even if something failed meanwhile.
    pub fn take_changed(&mut self) -> Changed {
        mem::take(&mut self.changed)
    }

    /// The account whose data a sync has replaced since the last call, because the login was for
    /// another one. The caller has to remove its files, even if something failed meanwhile.
    pub fn take_left_account(&mut self) -> Option<String> {
        self.left_account.take()
    }

    /// Sending many changes takes minutes. With this, the window does not have to wait for the last
    /// one. What it has heard, with the account it is about, is not in `take_changed` any more.
    pub fn on_progress(&mut self, tell: impl Fn(&str, Changed) + Send + Sync + 'static) {
        self.on_progress = Some(Box::new(tell));
    }

    /// What the user should hear about since the last call.
    pub fn take_alerts(&mut self) -> Vec<Alert> {
        mem::take(&mut self.alerts)
    }

    /// The time of the last successful sync of `saved_account`, also from an earlier start of the
    /// app. Another process can have switched the account.
    pub fn last_sync(&self) -> Result<Option<Timestamp>, StoreError> {
        let state = self.store.sync_state()?;
        let own = state.filter(|state| Some(&state.account) == self.saved_account.as_ref());
        Ok(own.and_then(|state| state.last_sync()))
    }
}

async fn wait_for(
    lock: impl FnOnce() -> io::Result<File> + Send + 'static,
) -> Result<File, StoreError> {
    let file = spawn_blocking(lock).await;
    Ok(file.expect("waiting for the lock does not panic")?)
}

fn backoff(failures: u32) -> Duration {
    SYNC_INTERVAL
        .saturating_mul(2_u32.saturating_pow(failures.saturating_sub(1)))
        .min(LONGEST_WAIT)
}

/// How long to wait after a failed sync. `failures` counts them, including this one.
pub fn wait_before_next_sync(error: &SyncError, failures: u32) -> Duration {
    let backoff = backoff(failures);
    match error {
        SyncError::Jira(JiraError::RateLimited {
            retry_after: Some(wait),
        }) => backoff.max(*wait),
        SyncError::Jira(JiraError::Unreachable { .. }) => OFFLINE_WAIT,
        _ => backoff,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn waits_longer_after_every_failure() {
        let wait = |error, failures| wait_before_next_sync(&error, failures);
        let failed = || SyncError::Jira(JiraError::IncompleteResults);
        let limited = |seconds| {
            SyncError::Jira(JiraError::RateLimited {
                retry_after: Some(Duration::from_secs(seconds)),
            })
        };

        assert_eq!(wait(failed(), 1), Duration::from_secs(60));
        assert_eq!(wait(failed(), 2), Duration::from_secs(120));
        assert_eq!(wait(failed(), 3), Duration::from_secs(240));
        assert_eq!(wait(failed(), 100), Duration::from_secs(900));
        assert_eq!(wait(limited(30), 1), Duration::from_secs(60));
        assert_eq!(wait(limited(3600), 1), Duration::from_secs(3600));
    }
}
