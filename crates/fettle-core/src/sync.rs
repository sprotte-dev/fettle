use std::{collections::BTreeSet, time::Duration};

use jiff::{SignedDuration, Timestamp};
use tokio::task::spawn_blocking;

use crate::{
    change::{Change, Edit, Rejection},
    credentials::{Credentials, CredentialsError},
    issue::{IssueDetails, Status},
    jira::{JiraClient, JiraError},
    store::{Store, StoreError, SyncState, Update, queue::Outcome},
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
/// A change that fails this often is given up, because it blocks everything behind it.
const MOST_ATTEMPTS: u32 = 5;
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
    has_sent: bool,
    /// The outer `None` means that Jira has not been asked yet.
    sprint_field: Option<Option<String>>,
}

impl Syncer {
    pub fn new(credentials: &Credentials, store: Store) -> Result<Self, SyncError> {
        Ok(Self {
            jira: JiraClient::new(credentials)?,
            store,
            has_sent: false,
            sprint_field: None,
        })
    }

    /// Sends the user's changes and then loads those of others. Returns whether anything visible
    /// changed. When loading fails, the saved issues stay as they were.
    pub async fn sync(&mut self) -> Result<bool, SyncError> {
        let _lock = spawn_blocking(self.store.lock_sync())
            .await
            .expect("waiting for the lock does not panic")
            .map_err(StoreError::Folder)?;
        self.has_sent = false;
        let user = self.jira.current_user().await?;
        // The email address can change, the user ID cannot.
        let account = format!("{} {}", user.id, self.jira.host());
        self.send_changes(&account).await?;
        // Later, so that the search looks back far enough for the changes of others.
        let started = Timestamp::now();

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
        let previous = previous.filter(|state| can_continue(state, &account, started));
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
        let mut known = self.store.issue_ids()?;
        known.extend(issues.iter().map(|details| details.issue.id.clone()));
        let unknown: BTreeSet<&str> = mine
            .iter()
            .chain(&in_sprint)
            .filter(|id| !known.contains(*id))
            .map(String::as_str)
            .collect();
        let unknown: Vec<&str> = unknown.into_iter().collect();
        for ids in unknown.chunks(IDS_PER_SEARCH) {
            let jql = format!("id in ({})", ids.join(","));
            issues.extend(self.jira.issues(&jql).await?);
        }

        // After a return to this account, the user's changes and drafts need their issues again.
        // One by one, because a search fails when one of them does not exist any more.
        for id in self.store.missing_issue_ids(&account)? {
            match self.jira.issue(&id).await {
                Ok(issue) => issues.push(issue),
                Err(JiraError::RequestFailed {
                    status: 400..=499, ..
                }) => {}
                Err(error) => return Err(error.into()),
            }
        }

        let changed = self.store.apply(&Update {
            issues,
            mine,
            in_sprint,
            state: SyncState {
                account,
                site: self.jira.site(),
                user,
                synced: started,
                fully_synced: previous.map_or(started, |state| state.fully_synced),
            },
        })?;
        Ok(self.has_sent || changed)
    }

    /// Whether the latest sync has taken changes out of the queue, even if it failed afterwards.
    pub fn has_sent(&self) -> bool {
        self.has_sent
    }

    async fn send_changes(&mut self, account: &str) -> Result<(), SyncError> {
        while let Some(change) = self.store.next_change(account)? {
            let result = match &change.edit {
                Edit::Comment(text) => self.send_comment(&change, text).await,
                _ => self.send_field(&change).await,
            };
            let outcome = match result {
                Ok(Some(outcome)) => outcome,
                Ok(None) => continue,
                // Jira refuses this change, so trying it again would not help.
                Err(SyncError::Jira(JiraError::RequestFailed {
                    status: 400..=499,
                    message,
                })) => rejected(message, None),
                // The login has just worked, so the change itself may be the cause.
                Err(SyncError::Jira(
                    error @ (JiraError::RequestFailed { .. }
                    | JiraError::SiteNotFound(_)
                    | JiraError::UnexpectedResponse(_)),
                )) => {
                    if change.attempts < MOST_ATTEMPTS {
                        self.store.count_failure(&change)?;
                        return Err(error.into());
                    }
                    rejected(error.to_string(), None)
                }
                Err(error) => return Err(error),
            };
            self.store.settle(&change, outcome)?;
            self.has_sent = true;
        }
        Ok(())
    }

    /// Returns `None` when the change is no longer in the queue.
    async fn send_comment(
        &mut self,
        change: &Change,
        text: &str,
    ) -> Result<Option<Outcome>, SyncError> {
        let id = &change.issue_id;
        let mark = change.mark();
        // After a lost response, the comment may be there already.
        if change.attempts > 0
            && let Some(comment) = self.jira.find_comment(id, &mark).await?
        {
            return Ok(Some(Outcome::Commented(comment)));
        }
        if !self.store.begin_attempt(change)? {
            return Ok(None);
        }
        let comment = self.jira.add_comment(id, text, &mark).await?;
        Ok(Some(Outcome::Commented(comment)))
    }

    /// Returns `None` when the user has replaced the change in the meantime.
    async fn send_field(&mut self, change: &Change) -> Result<Option<Outcome>, SyncError> {
        let id = &change.issue_id;
        let current = self.jira.issue(id).await?;
        if change.edit.is_in(&current) {
            return Ok(Some(Outcome::Applied));
        }
        // Labels are only added and removed, so they never replace the change of someone else.
        if let Some(value) = change.edit.current(&current) {
            let before = change.before.as_ref();
            if !before.is_some_and(|before| before.is_same_value(Some(&value))) {
                return Ok(Some(Outcome::Rejected {
                    rejection: Rejection {
                        reason: conflict(&value),
                        is_conflict: true,
                    },
                    current: Some(Box::new(current)),
                }));
            }
        }
        if !self.store.begin_attempt(change)? {
            return Ok(None);
        }
        match &change.edit {
            // The user may have picked from an outdated list.
            Edit::Status(new) => match transition_to(&current, new) {
                Ok(transition) => self.jira.change_status(id, &transition).await?,
                Err(reason) => return Ok(Some(rejected(reason, Some(current)))),
            },
            Edit::Assignee(assignee) => self.jira.assign(id, assignee.as_ref()).await?,
            edit => self.jira.edit(id, edit).await?,
        }
        Ok(Some(Outcome::Applied))
    }

    /// Loads who can be assigned, so that this works offline as well. Usually there is nothing to
    /// do. The issues do not wait for it, because this can take a while on a large site.
    pub async fn load_people(&mut self) -> Result<(), SyncError> {
        for project in self.store.projects_without_people()? {
            let people = match self.jira.assignable_people(&project).await {
                // Not everyone may see other users.
                Err(JiraError::RequestFailed {
                    status: 400..=499, ..
                }) => Vec::new(),
                people => people?,
            };
            self.store.save_people(&project, &people)?;
        }
        Ok(())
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
        Err(SyncError::Jira(JiraError::Unreachable { .. })) => OFFLINE_WAIT,
        _ => backoff,
    }
}

fn rejected(reason: String, current: Option<IssueDetails>) -> Outcome {
    Outcome::Rejected {
        rejection: Rejection {
            reason,
            is_conflict: false,
        },
        current: current.map(Box::new),
    }
}

/// Finds the way to a status. The error explains to the user why there is none.
fn transition_to(issue: &IssueDetails, status: &Status) -> Result<String, String> {
    let mut transitions = issue.transitions.iter().flatten();
    let transition = transitions.find(|way| way.to.id == status.id);
    match transition {
        None => Err(format!(
            "Jira does not allow this change from {}.",
            issue.issue.status.name
        )),
        Some(transition) if transition.needs_input => {
            Err("Jira needs more information for this. Change it in the browser.".to_owned())
        }
        Some(transition) => Ok(transition.id.clone()),
    }
}

/// Describes what someone else has done to the same field.
fn conflict(current: &Edit) -> String {
    let what = match current {
        Edit::Status(new) => format!("changed the status to {}", new.name),
        Edit::Assignee(Some(person)) => format!("assigned it to {}", person.name),
        Edit::Assignee(None) => "removed the assignee".to_owned(),
        Edit::Summary(summary) => format!("changed the summary to \"{summary}\""),
        Edit::Description(_) => "changed the description".to_owned(),
        Edit::Priority(Some(priority)) => format!("changed the priority to {}", priority.name),
        Edit::Priority(None) => "removed the priority".to_owned(),
        Edit::Due(Some(due)) => format!("changed the due date to {due}"),
        Edit::Due(None) => "removed the due date".to_owned(),
        Edit::Parent(Some(parent)) => format!("moved it to {}", parent.key),
        Edit::Parent(None) => "removed the parent".to_owned(),
        Edit::Comment(_) | Edit::Labels(_) => "changed it".to_owned(),
    };
    format!("Someone else {what}.")
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::issue::Person;

    fn state(synced: &str, fully_synced: &str) -> SyncState {
        SyncState {
            account: "demo".into(),
            site: "https://example.atlassian.net".into(),
            user: Person {
                id: "me".into(),
                name: "Demo Person".into(),
            },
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
