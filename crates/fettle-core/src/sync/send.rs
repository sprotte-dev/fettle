//! Sends the user's changes to Jira.

use super::{SyncError, Syncer};
use crate::{
    change::{Change, Edit, NewStatus, Rejection},
    issue::IssueDetails,
    jira::JiraError,
    store::queue::Outcome,
};

/// A change that fails this often is given up, because it blocks everything behind it.
const MOST_ATTEMPTS: u32 = 5;

impl Syncer {
    pub(super) async fn send_changes(&mut self, account: &str) -> Result<(), SyncError> {
        // After a switch to another account, the saved issues are still those of the old one.
        let is_saved_account = self
            .store
            .sync_state()?
            .is_some_and(|state| state.account == account);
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
                })) => rejected(message),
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
                    rejected(error.to_string())
                }
                Err(error) => return Err(error),
            };
            let is_applied = matches!(outcome, Outcome::Applied(_));
            let changed = self.store.settle(&change, outcome)?;
            self.changed.extend(changed);
            // Jira may have changed other fields along with it, and other status changes are
            // possible now. If this fails, the change still counts as sent.
            if is_applied
                && is_saved_account
                && let Some(issue) = self.jira.find_issue(&change.issue_id).await?
            {
                self.changed.extend(self.store.save_issues(&[issue])?);
            }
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
            return Ok(Some(Outcome::Applied(Some(comment))));
        }
        if !self.store.begin_attempt(change)? {
            return Ok(None);
        }
        let comment = self.jira.add_comment(id, text, &mark).await?;
        Ok(Some(Outcome::Applied(Some(comment))))
    }

    /// Returns `None` when the user has replaced the change in the meantime.
    async fn send_field(&mut self, change: &Change) -> Result<Option<Outcome>, SyncError> {
        let id = &change.issue_id;
        let current = self.jira.issue(id).await?;
        if change.edit.is_in(&current) {
            return Ok(Some(Outcome::Applied(None)));
        }
        // Labels are only added and removed, so they never replace the change of someone else.
        if let Some(value) = change.edit.current(&current) {
            let before = change.before.as_ref();
            if !before.is_some_and(|before| before.is_same_value(Some(&value))) {
                return Ok(Some(Outcome::Rejected {
                    rejection: Rejection {
                        reason: conflict(&value),
                        is_conflict: true,
                        needs_resolution: false,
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
                Ok(transition) => {
                    let resolution = new.resolution.as_ref();
                    self.jira.change_status(id, &transition, resolution).await?;
                }
                Err(refusal) => {
                    return Ok(Some(Outcome::Rejected {
                        rejection: refusal,
                        current: Some(Box::new(current)),
                    }));
                }
            },
            Edit::Assignee(assignee) => self.jira.assign(id, assignee.as_ref()).await?,
            edit => self.jira.edit(id, edit).await?,
        }
        Ok(Some(Outcome::Applied(None)))
    }
}

fn rejected(reason: String) -> Outcome {
    Outcome::Rejected {
        rejection: refusal(reason),
        current: None,
    }
}

fn refusal(reason: String) -> Rejection {
    Rejection {
        reason,
        is_conflict: false,
        needs_resolution: false,
    }
}

/// Finds the way to a status. The error explains to the user why there is none.
fn transition_to(issue: &IssueDetails, status: &NewStatus) -> Result<String, Rejection> {
    let mut transitions = issue.transitions.iter().flatten();
    let transition = transitions.find(|way| way.to.id == status.id);
    match transition {
        None => Err(refusal(format!(
            "Jira does not allow this change from {}.",
            issue.issue.status.name
        ))),
        Some(transition) if transition.needs_input => Err(refusal(
            "Jira needs more information for this. Change it in the browser.".to_owned(),
        )),
        Some(transition) if !transition.resolutions.is_empty() && status.resolution.is_none() => {
            Err(Rejection {
                needs_resolution: true,
                ..refusal("Jira needs a resolution for this.".to_owned())
            })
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
