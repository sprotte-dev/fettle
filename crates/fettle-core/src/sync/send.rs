//! Sends the user's changes to Jira.

use serde_json::Value;

use super::{SyncError, Syncer};
use crate::{
    change::{Audience, Change, Edit, FieldEdit, NewComment, NewStatus, Rejection},
    issue::IssueDetails,
    jira::{JiraError, edit::Sent},
    store::queue::Outcome,
};

/// A change that fails this often is given up, because it blocks everything behind it.
const MOST_FAILURES: u32 = 5;

fn last_failure(change: &Change) -> bool {
    change.attempts >= MOST_FAILURES - 1
}

impl Syncer {
    pub(super) async fn send_changes(
        &mut self,
        account: &str,
        user_id: &str,
    ) -> Result<(), SyncError> {
        // After a switch to another account, the saved issues are still those of the old one.
        let is_saved_account = self
            .store
            .sync_state()?
            .is_some_and(|state| state.account == account);
        while let Some(change) = self.store.next_change(account)? {
            let result = match &change.edit {
                Edit::Comment(comment) => self.send_comment(&change, comment, user_id).await,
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
                Err(SyncError::Jira(error)) if may_be_the_change(&error) => {
                    if !last_failure(&change) {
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
        comment: &NewComment,
        user_id: &str,
    ) -> Result<Option<Outcome>, SyncError> {
        let id = &change.issue_id;
        let body = &comment.body;
        let mark = change.mark();
        // After a lost response, the comment may be there already.
        if change.may_have_arrived {
            match self.jira.find_comment(id, &mark, user_id, comment).await? {
                Some(Sent::Complete(comment)) => {
                    return Ok(Some(Outcome::Applied(Some(comment))));
                }
                Some(Sent::Unformatted(sent)) => {
                    return self.format_comment(change, &sent, body).await.map(Some);
                }
                Some(Sent::Ambiguous) => {
                    return Ok(Some(unformatted(
                        "This comment may already be in Jira. Check it there before retrying."
                            .to_owned(),
                    )));
                }
                None => {}
            }
        }
        let is_internal = match comment.audience {
            Some(audience) => audience == Audience::Team,
            None => self.has_customers(id).await?,
        };
        if !self.store.begin_attempt(change)? {
            return Ok(None);
        }
        if !is_internal {
            let comment = self.jira.add_comment(id, body, &mark).await?;
            return Ok(Some(Outcome::Applied(Some(comment))));
        }
        match self.jira.add_internal_comment(id, body, &mark).await {
            Ok(sent) => self.format_comment(change, &sent, body).await.map(Some),
            Err(JiraError::RequestFailed { status: 404, .. }) => {
                let sent = self
                    .jira
                    .add_internal_comment_without_request(id, body, &mark)
                    .await?;
                Ok(Some(Outcome::Applied(Some(sent))))
            }
            Err(error) if error.is_refusal() => Ok(Some(rejected(format!(
                "Jira did not accept this as an internal comment, so it was not sent. {error}"
            )))),
            Err(error) => Err(error.into()),
        }
    }

    /// The second half of sending an internal comment.
    async fn format_comment(
        &mut self,
        change: &Change,
        comment_id: &str,
        body: &Value,
    ) -> Result<Outcome, SyncError> {
        let formatted = self
            .jira
            .format_internal_comment(&change.issue_id, comment_id, body, &change.mark())
            .await;
        let error = match formatted {
            Ok(comment) => return Ok(Outcome::Applied(Some(comment))),
            Err(error) => error,
        };
        let is_last = last_failure(change) && may_be_the_change(&error);
        if !error.is_refusal() && !is_last {
            return Err(error.into());
        }
        let reason = format!(
            "Your team can already read this comment in Jira, but without its formatting and \
             mentions. {error}"
        );
        Ok(unformatted(reason))
    }

    /// Asks Jira itself, because the issue may have moved to another project.
    async fn has_customers(&mut self, issue_id: &str) -> Result<bool, SyncError> {
        let fields = self.jira.issue(issue_id).await?.issue.fields;
        match (fields.has_customers, fields.project) {
            (None, Some(project)) => Ok(self.jira.has_customers(&project.id).await?),
            // In doubt, the comment must not become public.
            (known, _) => Ok(known.unwrap_or(true)),
        }
    }

    /// Returns `None` when the user has replaced the change in the meantime.
    async fn send_field(&mut self, change: &Change) -> Result<Option<Outcome>, SyncError> {
        let id = &change.issue_id;
        let current = self.jira.issue(id).await?;
        if change.edit.is_in(&current) {
            return Ok(Some(Outcome::Confirmed(Box::new(current))));
        }
        // What is only added and removed, such as labels, never replaces the change of someone
        // else.
        if let Some(value) = change.edit.current(&current) {
            let before = change.before.as_ref();
            if !before.is_some_and(|before| before.is_same_value(Some(&value))) {
                return Ok(Some(Outcome::Rejected {
                    rejection: Rejection {
                        is_conflict: true,
                        ..refusal(conflict(&value))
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

fn unformatted(reason: String) -> Outcome {
    Outcome::Rejected {
        rejection: Rejection {
            has_arrived: true,
            ..refusal(reason)
        },
        current: None,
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
        has_arrived: false,
    }
}

/// Whether an error can be about the change, because the login has just worked.
fn may_be_the_change(error: &JiraError) -> bool {
    matches!(
        error,
        JiraError::RequestFailed { .. }
            | JiraError::SiteNotFound(_)
            | JiraError::UnexpectedResponse(_)
    )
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
        Edit::Field(FieldEdit { field, value }) => match value {
            None => format!("emptied {}", field.name),
            Some(value) => match value.short_text() {
                Some(text) => format!("changed {} to {text}", field.name),
                None => format!("changed {}", field.name),
            },
        },
        Edit::Comment(_) | Edit::Labels(_) | Edit::Entries(_) => "changed it".to_owned(),
    };
    format!("Someone else {what}.")
}
