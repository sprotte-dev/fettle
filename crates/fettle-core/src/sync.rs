use std::time::Duration;

use jiff::Timestamp;
use tokio::task::spawn_blocking;

use crate::{
    credentials::{Credentials, CredentialsError},
    jira::{JiraClient, JiraError},
    store::{Changed, Store, StoreError},
};

mod load;
mod send;

const SYNC_INTERVAL: Duration = Duration::from_secs(60);
pub const LONGEST_WAIT: Duration = Duration::from_secs(15 * 60);
/// Without a connection there is no server to spare, and changes should leave soon after it is back.
const OFFLINE_WAIT: Duration = Duration::from_secs(15);

#[derive(Debug, thiserror::Error)]
pub enum SyncError {
    #[error(transparent)]
    Credentials(#[from] CredentialsError),
    #[error(transparent)]
    Jira(#[from] JiraError),
    #[error(transparent)]
    Store(#[from] StoreError),
}

/// Keeps the saved issues in step with Jira, in both directions.
pub struct Syncer {
    jira: JiraClient,
    store: Store,
    changed: Changed,
    /// The outer `None` means that Jira has not been asked yet.
    sprint_field: Option<Option<String>>,
}

impl Syncer {
    pub fn new(credentials: &Credentials, store: Store) -> Result<Self, SyncError> {
        Ok(Self {
            jira: JiraClient::new(credentials)?,
            store,
            changed: Changed::default(),
            sprint_field: None,
        })
    }

    /// Sends the user's changes and then loads those of others. When loading fails, the saved
    /// issues stay as they were.
    pub async fn sync(&mut self) -> Result<(), SyncError> {
        self.changed = Changed::default();
        let _lock = spawn_blocking(self.store.lock_sync())
            .await
            .expect("waiting for the lock does not panic")
            .map_err(StoreError::Folder)?;
        let user = self.jira.current_user().await?;
        // The email address can change, the user ID cannot.
        let account = format!("{} {}", user.id, self.jira.host());
        self.send_changes(&account).await?;
        self.load_changes(account, user).await
    }

    /// What the latest sync changed, even if it failed afterwards.
    pub fn changed(&self) -> &Changed {
        &self.changed
    }

    /// The time of the last successful sync, also from an earlier start of the app.
    pub fn last_sync(&self) -> Result<Option<Timestamp>, StoreError> {
        Ok(self.store.sync_state()?.map(|state| state.synced))
    }
}

/// How long to wait after a sync. `failures` counts the failed syncs in a row.
pub fn wait_before_next_sync(result: &Result<(), SyncError>, failures: u32) -> Duration {
    let backoff = SYNC_INTERVAL
        .saturating_mul(2_u32.saturating_pow(failures.saturating_sub(1)))
        .min(LONGEST_WAIT);
    match result {
        Err(SyncError::Jira(JiraError::RateLimited {
            retry_after: Some(wait),
        })) => backoff.max(*wait),
        Err(SyncError::Jira(JiraError::Unreachable { .. })) => OFFLINE_WAIT,
        _ => backoff,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn waits_longer_after_every_failure() {
        let minutes = |result, failures| wait_before_next_sync(&result, failures).as_secs() / 60;
        let failed = || Err(SyncError::Jira(JiraError::IncompleteResults));
        let limited = |seconds| {
            Err(SyncError::Jira(JiraError::RateLimited {
                retry_after: Some(Duration::from_secs(seconds)),
            }))
        };

        assert_eq!(minutes(Ok(()), 0), 1);
        assert_eq!(minutes(failed(), 1), 1);
        assert_eq!(minutes(failed(), 2), 2);
        assert_eq!(minutes(failed(), 3), 4);
        assert_eq!(minutes(failed(), 100), 15);
        assert_eq!(minutes(limited(30), 1), 1);
        assert_eq!(minutes(limited(3600), 1), 60);
    }
}
