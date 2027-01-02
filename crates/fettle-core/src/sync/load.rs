//! Loads issues and the people who can work on them.

use std::collections::BTreeSet;

use jiff::{SignedDuration, Timestamp};
use tokio::time::Instant;

use super::{LONGEST_WAIT, SyncError, Syncer};
use crate::{
    issue::Person,
    jira::{JiraError, unless_refused},
    store::{SyncState, Update},
};

const MINE: &str = "assignee = currentUser()";
/// Jira's search can lag behind by a few minutes, so every sync looks back a little further.
const OVERLAP_MINUTES: i64 = 5;
/// Some changes, such as a renamed status, do not count as an update of the issue.
const FULL_SYNC_INTERVAL: SignedDuration = SignedDuration::from_hours(24);
/// Keeps the search for single issues well below the length limit of a web address.
const IDS_PER_SEARCH: usize = 100;

impl Syncer {
    /// Loads what others have changed since the previous sync.
    pub(super) async fn load_changes(
        &mut self,
        account: String,
        user: Person,
    ) -> Result<(), SyncError> {
        // The next sync looks back to this moment, so it has to be before the first request.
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
        let query = match &previous {
            Some(state) => {
                let is_updated = updated_since(state.synced, started);
                format!("{relevant} AND {is_updated}")
            }
            None => relevant,
        };
        // Deleted and reassigned issues do not show up as changed. They are missing in the lists
        // of IDs instead.
        let (mut issues, mut mine, mut in_sprint) =
            tokio::try_join!(self.jira.issues(&query), self.jira.issue_ids(MINE), async {
                match &in_sprint {
                    Some(in_sprint) => self.jira.issue_ids(in_sprint).await,
                    None => Ok(Vec::new()),
                }
            },)?;

        // A starting sprint brings in issues that have not changed for a long time. They may be
        // saved already, but only with what a list shows or with old comments.
        let mut known = if previous.is_some() {
            self.store.ids_with_current_details()?
        } else {
            Default::default()
        };
        known.extend(issues.iter().map(|details| details.issue.id.clone()));
        let unknown: BTreeSet<String> = mine
            .iter()
            .chain(&in_sprint)
            .filter(|id| !known.contains(*id))
            .cloned()
            .collect();
        let ids: Vec<&str> = unknown.iter().map(String::as_str).collect();
        for ids in ids.chunks(IDS_PER_SEARCH) {
            let jql = format!("id in ({})", ids.join(","));
            let found = self.jira.issues(&jql).await?;
            known.extend(found.iter().map(|details| details.issue.id.clone()));
            issues.extend(found);
        }

        // The search for details can miss an ID that the list just returned. Check those
        // issues directly.
        for id in unknown {
            if !known.contains(&id)
                && let Some(details) = self.jira.find_issue(&id).await?
            {
                known.insert(id);
                issues.push(details);
            }
        }
        let is_first = previous.is_none();
        self.lists.needs_choices |= is_first;
        // Also those of drafts and changes from a previous login.
        let mut restore_at = self.restore_at;
        if is_first || restore_at.is_some_and(|time| time <= Instant::now()) {
            restore_at = None;
            for id in self.store.missing_issue_ids(&account)? {
                if known.contains(&id) {
                    continue;
                }
                match self.jira.find_issue(&id).await {
                    Ok(found) => issues.extend(found),
                    Err(error) if error.stops_everything() => return Err(error.into()),
                    // No list needs it, so it must not keep them from loading.
                    Err(error) => {
                        restore_at = Some(Instant::now() + LONGEST_WAIT);
                        // The next ones would probably take until the timeout as well.
                        if matches!(error, JiraError::TimedOut(_)) {
                            break;
                        }
                    }
                }
            }
        }
        // Membership would make an old copy kept by a draft count as current next time.
        mine.retain(|id| known.contains(id));
        in_sprint.retain(|id| known.contains(id));

        let left = self.saved_account.clone().filter(|saved| *saved != account);
        let applied = self.store.apply(&Update {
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
        self.changed.extend(applied);
        self.left_account = left.or(self.left_account.take());
        self.restore_at = restore_at;
        Ok(())
    }

    /// Loads who can be assigned, so that this works offline as well. Usually there is nothing to
    /// do. The issues do not wait for it, because this can take a while on a large site.
    pub async fn load_people(&mut self) -> Result<(), SyncError> {
        let Some(account) = self.lists.account.as_deref() else {
            return Ok(());
        };
        for project in self.store.projects_without_people(account)? {
            // Not everyone may see other users.
            let people = unless_refused(self.jira.assignable_people(&project).await)?;
            self.store
                .save_people_for(account, &project, people.unwrap_or_default())?;
        }
        Ok(())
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
    previous.account == account && is_recent(previous.synced, previous.fully_synced, now)
}

pub(super) fn is_recent(synced: Timestamp, fully_synced: Timestamp, now: Timestamp) -> bool {
    // The clock of the Mac may have been set back.
    synced <= now && now.duration_since(fully_synced) < FULL_SYNC_INTERVAL
}

/// Finds the issues that were updated after this time.
pub(super) fn updated_since(synced: Timestamp, now: Timestamp) -> String {
    format!("updated >= -{}m", minutes_since(synced, now))
}

/// How far a search has to look back to find everything after this time.
pub(super) fn minutes_since(synced: Timestamp, now: Timestamp) -> i64 {
    now.duration_since(synced).as_mins() + OVERLAP_MINUTES
}

#[cfg(test)]
mod tests {
    use super::*;

    fn state(synced: &str, fully_synced: &str) -> SyncState {
        SyncState {
            account: "demo".into(),
            site: "https://example.atlassian.net".into(),
            user: Person {
                id: "me".into(),
                name: "Demo Person".into(),
                picture: None,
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
}
