//! Sends the user's changes to Jira.

use serde_json::Value;

use super::{SyncError, Syncer};
use crate::{
    change::{
        Audience, Change, Edit, FieldEdit, NewComment, NewStatus, Rejection, is_same_content,
    },
    fields::{Field, FieldType, FilledField},
    issue::{IssueDetails, Transition},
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
        if let Some(value) = set_by_others(change, &current) {
            return Ok(Some(Outcome::Rejected {
                rejection: Rejection {
                    is_conflict: true,
                    ..refusal(conflict(&value))
                },
                current: Some(Box::new(current)),
            }));
        }
        if !self.store.begin_attempt(change)? {
            return Ok(None);
        }
        let Edit::Status(new) = &change.edit else {
            self.jira.edit(id, &change.edit).await?;
            return Ok(Some(Outcome::Applied(None)));
        };
        // The user may have picked from an outdated list.
        let transition = match transition_to(&current, new) {
            Ok(transition) => transition,
            Err(refusal) => {
                return Ok(Some(Outcome::Rejected {
                    rejection: refusal,
                    current: Some(Box::new(current)),
                }));
            }
        };
        let is_asked = |id: &str| {
            transition.is_some_and(|way| {
                let mut asked = way.fields.iter().chain(way.optional.iter().flatten());
                asked.any(|asked| asked.field.id == id)
            })
        };
        let missing = new.fields.iter().filter(|filled| {
            let now = current.value_of(&filled.field.id);
            !is_same_content(now.as_ref(), Some(&filled.value))
        });
        // Jira refuses a status change with fields that it does not ask for.
        let (fields, others): (Vec<_>, Vec<_>) = missing
            .cloned()
            .partition(|filled| is_asked(&filled.field.id));
        for filled in &others {
            self.jira.edit(id, &filled.into()).await?;
        }
        if let Some(transition) = transition {
            let new = NewStatus {
                fields,
                ..new.clone()
            };
            self.jira.change_status(id, &transition.id, &new).await?;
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
        is_incomplete: false,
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

/// What someone else has changed since the user made the change.
fn set_by_others(change: &Change, current: &IssueDetails) -> Option<Edit> {
    let before = change.before.as_ref();
    let Edit::Status(new) = &change.edit else {
        // What is only added and removed, such as labels, never replaces the change of someone
        // else.
        let value = change.edit.current(current)?;
        let is_known = before.is_some_and(|before| before.is_same_value(Some(&value)));
        return (!is_known).then_some(value);
    };
    let before = match before {
        Some(Edit::Status(before)) => Some(before),
        _ => None,
    };
    let status = &current.issue.status;
    if status.id != new.id && before.is_none_or(|before| before.id != status.id) {
        return Some(Edit::Status(status.clone().into()));
    }
    new.fields.iter().find_map(|FilledField { field, value }| {
        let now = current.value_of(&field.id);
        let known = before.and_then(|before| before.value_of(&field.id));
        let is_known = [Some(value), known]
            .into_iter()
            .any(|value| is_same_content(now.as_ref(), value));
        (!is_known).then(|| {
            Edit::Field(FieldEdit {
                field: field.clone(),
                value: now,
            })
        })
    })
}

/// Like "Reviewer and QA engineer". `None` without any.
fn names<'a>(fields: impl Iterator<Item = &'a Field>) -> Option<String> {
    let names: Vec<_> = fields.map(|field| &*field.name).collect();
    (!names.is_empty()).then(|| names.join(" and "))
}

/// Finds the way to a status, unless the issue has it already. The error explains to the user why
/// there is none.
fn transition_to<'a>(
    issue: &'a IssueDetails,
    status: &NewStatus,
) -> Result<Option<&'a Transition>, Rejection> {
    if issue.issue.status.id == status.id {
        return Ok(None);
    }
    let mut transitions = issue.transitions.iter().flatten();
    let Some(transition) = transitions.find(|way| way.to.id == status.id) else {
        return Err(refusal(format!(
            "Jira does not allow this change from {}.",
            issue.issue.status.name
        )));
    };
    let required = transition.fields.iter().map(|required| &required.field);
    let missing: Vec<_> = required
        .filter(|field| status.value_of(&field.id).is_none() && issue.value_of(&field.id).is_none())
        .collect();
    if missing.iter().any(|field| field.kind == FieldType::Other) {
        return Err(refusal(
            "Jira needs more information for this. Change it in the browser.".to_owned(),
        ));
    }
    let needs_resolution = !transition.resolutions.is_empty() && status.resolution.is_none();
    let what = match (needs_resolution, names(missing.into_iter())) {
        (false, None) => return Ok(Some(transition)),
        (true, None) => "a resolution".to_owned(),
        (false, Some(names)) => names,
        (true, Some(names)) => format!("a resolution and {names}"),
    };
    Err(Rejection {
        is_incomplete: true,
        ..refusal(format!("Jira needs {what} for this."))
    })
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
