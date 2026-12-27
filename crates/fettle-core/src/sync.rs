use std::{
    collections::{BTreeSet, HashSet},
    time::Duration,
};

use jiff::{SignedDuration, Timestamp};

use crate::{
    credentials::{Credentials, CredentialsError},
    jira::{JiraClient, JiraError},
    store::{Store, StoreError, SyncState, Update},
};

const MINE: &str = "assignee = currentUser()";
/// Jira's search can lag behind by a few minutes, so every sync looks back a little further.
const OVERLAP_MINUTES: i64 = 5;
/// Some changes, such as a renamed status, do not count as an update of the issue.
const FULL_SYNC_INTERVAL: SignedDuration = SignedDuration::from_hours(24);
/// Keeps the search for single issues well below the length limit of a web address.
const IDS_PER_SEARCH: usize = 100;

const SYNC_INTERVAL: Duration = Duration::from_secs(60);
pub const LONGEST_WAIT: Duration = Duration::from_secs(15 * 60);

#[derive(Debug, thiserror::Error)]
pub enum SyncError {
    #[error(transparent)]
    Credentials(#[from] CredentialsError),
    #[error(transparent)]
    Jira(#[from] JiraError),
    #[error(transparent)]
    Store(#[from] StoreError),
}

/// Keeps the saved issues in step with Jira.
pub struct Syncer {
    jira: JiraClient,
    store: Store,
    account: String,
    /// The outer `None` means that Jira has not been asked yet.
    sprint_field: Option<Option<String>>,
}

impl Syncer {
    pub fn new(credentials: &Credentials, store: Store) -> Result<Self, SyncError> {
        let jira = JiraClient::new(credentials)?;
        Ok(Self {
            account: format!("{} {}", credentials.email, jira.host()),
            jira,
            store,
            sprint_field: None,
        })
    }

    /// Returns whether anything visible changed. When this fails, the saved issues stay as they
    /// were.
    pub async fn sync(&mut self) -> Result<bool, SyncError> {
        let started = Timestamp::now();
        self.jira.check_login().await?;

        let sprints = self.current_sprints().await?;
        let in_sprint = (!sprints.is_empty()).then(|| {
            let ids: Vec<String> = sprints.iter().map(u64::to_string).collect();
            format!("sprint in ({})", ids.join(","))
        });
        let relevant = match &in_sprint {
            Some(in_sprint) => format!("({MINE} OR {in_sprint})"),
            None => MINE.to_owned(),
        };

        let previous = self.store.sync_state()?;
        let previous = previous.filter(|state| can_continue(state, &self.account, started));
        let changed = match &previous {
            Some(state) => {
                let minutes = started.duration_since(state.synced).as_mins() + OVERLAP_MINUTES;
                format!("{relevant} AND updated >= -{minutes}m")
            }
            None => relevant,
        };
        // Deleted and reassigned issues do not show up as changed. They are missing in the lists
        // of IDs instead.
        let (mut issues, mine, in_sprint) = tokio::try_join!(
            self.jira.issues(&changed),
            self.jira.issue_ids(MINE),
            async {
                match &in_sprint {
                    Some(in_sprint) => self.jira.issue_ids(in_sprint).await,
                    None => Ok(Vec::new()),
                }
            },
        )?;

        // A starting sprint brings in issues that have not changed for a long time.
        let saved = self.store.issues()?;
        let known: HashSet<&String> = saved
            .iter()
            .chain(issues.iter().map(|details| &details.issue))
            .map(|issue| &issue.id)
            .collect();
        let unknown: BTreeSet<&str> = mine
            .iter()
            .chain(&in_sprint)
            .filter(|id| !known.contains(id))
            .map(String::as_str)
            .collect();
        let unknown: Vec<&str> = unknown.into_iter().collect();
        for ids in unknown.chunks(IDS_PER_SEARCH) {
            let jql = format!("id in ({})", ids.join(","));
            issues.extend(self.jira.issues(&jql).await?);
        }

        let changed = self.store.apply(&Update {
            issues,
            mine,
            in_sprint,
            state: SyncState {
                account: self.account.clone(),
                synced: started,
                fully_synced: previous.map_or(started, |state| state.fully_synced),
            },
        })?;
        Ok(changed)
    }

    /// The time of the last successful sync, also from an earlier start of the app.
    pub fn last_sync(&self) -> Result<Option<Timestamp>, StoreError> {
        Ok(self.store.sync_state()?.map(|state| state.synced))
    }

    async fn current_sprints(&mut self) -> Result<BTreeSet<u64>, JiraError> {
        let field = match &self.sprint_field {
            Some(field) => field,
            None => self.sprint_field.insert(self.jira.sprint_field().await?),
        };
        match field {
            Some(field) => self.jira.active_sprints(MINE, field).await,
            None => Ok(BTreeSet::new()),
        }
    }
}

/// Whether loading only the changes since the previous sync is enough.
fn can_continue(previous: &SyncState, account: &str, now: Timestamp) -> bool {
    previous.account == account
        // The clock of the Mac may have been set back.
        && previous.synced <= now
        && now.duration_since(previous.fully_synced) < FULL_SYNC_INTERVAL
}

/// How long to wait after a sync. `failures` counts the failed syncs in a row.
pub fn wait_before_next_sync(result: &Result<bool, SyncError>, failures: u32) -> Duration {
    let backoff = SYNC_INTERVAL
        .saturating_mul(2_u32.saturating_pow(failures.saturating_sub(1)))
        .min(LONGEST_WAIT);
    match result {
        Err(SyncError::Jira(JiraError::RateLimited {
            retry_after: Some(wait),
        })) => backoff.max(*wait),
        _ => backoff,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn state(synced: &str, fully_synced: &str) -> SyncState {
        SyncState {
            account: "demo".into(),
            synced: synced.parse().unwrap(),
            fully_synced: fully_synced.parse().unwrap(),
        }
    }

    #[test]
    fn loads_everything_once_a_day_and_for_another_account() {
        let now = "2026-12-27T12:00:00Z".parse().unwrap();
        let recent = state("2026-12-27T11:59:00Z", "2026-12-26T12:00:01Z");
        let a_day_old = state("2026-12-27T11:59:00Z", "2026-12-26T12:00:00Z");
        let from_the_future = state("2026-12-27T12:01:00Z", "2026-12-27T11:00:00Z");

        assert!(can_continue(&recent, "demo", now));
        assert!(!can_continue(&recent, "someone else", now));
        assert!(!can_continue(&a_day_old, "demo", now));
        assert!(!can_continue(&from_the_future, "demo", now));
    }

    #[test]
    fn waits_longer_after_every_failure() {
        let minutes = |result, failures| wait_before_next_sync(&result, failures).as_secs() / 60;
        let failed = || Err(SyncError::Jira(JiraError::IncompleteResults));
        let limited = |seconds| {
            Err(SyncError::Jira(JiraError::RateLimited {
                retry_after: Some(Duration::from_secs(seconds)),
            }))
        };

        assert_eq!(minutes(Ok(true), 0), 1);
        assert_eq!(minutes(failed(), 1), 1);
        assert_eq!(minutes(failed(), 2), 2);
        assert_eq!(minutes(failed(), 3), 4);
        assert_eq!(minutes(failed(), 100), 15);
        assert_eq!(minutes(limited(30), 1), 1);
        assert_eq!(minutes(limited(3600), 1), 60);
    }
}
