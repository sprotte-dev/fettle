//! Sends the user's changes to Jira.

use std::{collections::HashSet, mem, time::Duration};

use serde_json::Value;
use tokio::time::Instant;

use super::{LONGEST_WAIT, SYNC_INTERVAL, SyncError, Syncer, backoff};
use crate::{
    change::{
        Audience, Change, CommentText, Edit, FieldEdit, NewComment, NewStatus, Rejection,
        is_same_content,
    },
    fields::{Field, FieldType, FilledField},
    issue::{Comment, IssueDetails, Transition},
    jira::{JiraClient, JiraError, edit::Sent},
    store::queue::Outcome,
};

/// A change that fails this often is given up, because it blocks later ones of the same issue.
const MOST_FAILURES: u32 = 5;
/// After this many in one sync, the rest waits for the next one. Each can take until the timeout,
/// and loading comes after them.
const MOST_FAILURES_AT_ONCE: usize = 3;
/// Jira may want to be asked again at once, but every attempt is a whole sync.
const SHORTEST_HOLD: Duration = Duration::from_secs(5);
const MAY_HAVE_ARRIVED: &str =
    "This comment may already be in Jira. Check it there before trying again.";
/// All that Jira says about a picture or another file in a text that it does not accept.
const REFUSED_FILE: &str = "ATTACHMENT_VALIDATION_ERROR";
const NO_SUCH_FILE: &str = "Jira does not accept a picture or another file in this text. Edit the \
                            text and remove it there. This does not delete any attachment.";
const NOT_INTERNAL: &str = "Jira did not keep this reply internal";

/// An attempt that did not get through.
struct Failure {
    error: SyncError,
    arrival: Arrival,
}

/// What Jira has of a comment after a failure. All other changes can be compared with the issue.
enum Arrival {
    Nothing,
    Unknown,
    /// The plain text of an internal comment.
    Unformatted,
}

impl Failure {
    fn unknown(error: impl Into<SyncError>) -> Self {
        Self {
            error: error.into(),
            arrival: Arrival::Unknown,
        }
    }

    /// For the request that adds a comment.
    fn adding(error: JiraError) -> Self {
        if error.is_refusal() {
            error.into()
        } else {
            Self::unknown(error)
        }
    }
}

impl<E: Into<SyncError>> From<E> for Failure {
    fn from(error: E) -> Self {
        Self {
            error: error.into(),
            arrival: Arrival::Nothing,
        }
    }
}

impl Arrival {
    /// What the user hears when there is no further attempt.
    fn explain(&self, error: JiraError) -> Rejection {
        match (self, error) {
            (
                Self::Nothing,
                JiraError::RequestFailed {
                    status: 400..=499,
                    message,
                },
            ) => refusal(if message.contains(REFUSED_FILE) {
                NO_SUCH_FILE.to_owned()
            } else {
                message
            }),
            (Self::Nothing, error) => refusal(error.to_string()),
            (Self::Unknown, error) => arrived(format!("{MAY_HAVE_ARRIVED} {error}")),
            (Self::Unformatted, error) => arrived(format!(
                "Your team can already read this comment in Jira, but without its formatting and \
                 mentions. {error}"
            )),
        }
    }
}

/// A change that may get through later, and what the user hears otherwise.
pub(super) struct FailedChange {
    change: Change,
    rejection: Rejection,
}

impl Syncer {
    /// Returns the changes that have failed because of themselves or because Jira does not work.
    /// Only loading shows which, see `count_failures`.
    pub(super) async fn send_changes(
        &mut self,
        account: &str,
        user_id: &str,
    ) -> Result<Vec<FailedChange>, SyncError> {
        // After a switch to another account, the saved issues are still those of the old one.
        let is_saved_account = self
            .store
            .sync_state()?
            .is_some_and(|state| state.account == account);
        let now = Instant::now();
        let mut waiting: HashSet<String> = self.held.keys().cloned().collect();
        let mut failures = Vec::new();
        while failures.len() < MOST_FAILURES_AT_ONCE {
            let Some(change) = self.store.next_change(account, &waiting)? else {
                // Issues that have failed before come last. Otherwise, a few of them could use up
                // every sync.
                let count = waiting.len();
                self.held
                    .retain(|id, until| *until > now || !waiting.remove(id));
                if waiting.len() == count {
                    break;
                }
                continue;
            };
            if let Some(tell) = &self.on_progress
                && is_saved_account
                && !self.changed.is_empty()
            {
                tell(account, mem::take(&mut self.changed));
            }
            let result = match &change.edit {
                Edit::Comment(comment) => self.send_comment(&change, comment, user_id).await,
                Edit::CommentText(text) => self.send_comment_text(&change, text).await,
                _ => self.send_field(&change, user_id).await,
            };
            let outcome = match result {
                Ok(Some(outcome)) => outcome,
                Ok(None) => continue,
                Err(Failure {
                    error: SyncError::Jira(error),
                    arrival,
                }) => match error {
                    _ if error.stops_everything() => return Err(error.into()),
                    JiraError::IssueLimited { retry_after } => {
                        self.hold(&change.issue_id, retry_after.unwrap_or(SYNC_INTERVAL));
                        waiting.insert(change.issue_id);
                        continue;
                    }
                    // Jira refuses this change, so trying it again would not help.
                    _ if error.is_refusal() => Outcome::Rejected {
                        rejection: arrival.explain(error),
                        current: None,
                    },
                    _ => {
                        self.hold(&change.issue_id, backoff(change.attempts + 1));
                        waiting.insert(change.issue_id.clone());
                        let rejection = arrival.explain(error);
                        failures.push(FailedChange { change, rejection });
                        continue;
                    }
                },
                Err(Failure { error, .. }) => return Err(error),
            };
            let is_applied = matches!(outcome, Outcome::Applied(_));
            let changed = self.store.settle(&change, outcome)?;
            self.changed.extend(changed);
            if !is_applied || !is_saved_account {
                continue;
            }
            // Jira may have changed other fields along with it, and other status changes are
            // possible now. If this fails, the change still counts as sent.
            match self.jira.find_issue(&change.issue_id).await {
                Ok(Some(mut issue)) => {
                    // Jira can allow other things in another status.
                    if let (Edit::Status(_), Some(content)) = (&change.edit, &mut issue.content) {
                        let _ = self.jira.add_rights(&change.issue_id, content).await;
                    }
                    self.changed.extend(self.store.save_issues(&[issue])?);
                }
                Err(error) if error.stops_everything() => return Err(error.into()),
                Ok(None) | Err(_) => {}
            }
        }
        Ok(failures)
    }

    /// Call this only after Jira has answered everything else. An outage must not use up the
    /// attempts of a change.
    pub(super) fn count_failures(&mut self, failures: Vec<FailedChange>) -> Result<(), SyncError> {
        for FailedChange { change, rejection } in failures {
            if change.attempts + 1 >= MOST_FAILURES {
                let outcome = Outcome::Rejected {
                    rejection,
                    current: None,
                };
                self.changed.extend(self.store.settle(&change, outcome)?);
                self.held.remove(&change.issue_id);
            } else if !self.store.count_failure(&change)? {
                // The user has replaced it, and the new one can go at once.
                self.held.remove(&change.issue_id);
            }
        }
        Ok(())
    }

    /// When Jira does not work at all, the wait until the next sync is enough. They stay in `held`,
    /// so that the changes of other issues still come first.
    pub(super) fn end_waiting(&mut self, failures: &[FailedChange]) {
        for failure in failures {
            let id = failure.change.issue_id.clone();
            self.held.insert(id, Instant::now());
        }
    }

    fn hold(&mut self, issue_id: &str, wait: Duration) {
        let now = Instant::now();
        let until = now
            .checked_add(wait.max(SHORTEST_HOLD))
            .unwrap_or(now + LONGEST_WAIT);
        self.held.insert(issue_id.to_owned(), until);
    }

    /// Returns `None` when the change no longer waits in the queue.
    async fn send_comment(
        &mut self,
        change: &Change,
        comment: &NewComment,
        user_id: &str,
    ) -> Result<Option<Outcome>, Failure> {
        let id = &change.issue_id;
        let body = &comment.body;
        let mark = change.mark();
        // After a lost response, the comment may be there already.
        if change.may_have_arrived {
            let found = self
                .jira
                .find_comment(id, &mark, user_id, comment, change.created)
                .await;
            match found.map_err(Failure::unknown)? {
                Some(Sent::Complete(found)) => {
                    return self.check_reply(change, comment, found).await.map(Some);
                }
                Some(Sent::Unformatted(sent)) => {
                    return self.format_comment(change, &sent, body).await.map(Some);
                }
                Some(Sent::Ambiguous) => {
                    return Ok(Some(Outcome::Rejected {
                        rejection: arrived(MAY_HAVE_ARRIVED.to_owned()),
                        current: None,
                    }));
                }
                // It was there, so someone has changed or deleted it in Jira. Only the user can
                // decide to send it again, and then this attempt counts as an uncertain one.
                None if change.has_arrived => {
                    let outcome = Outcome::Rejected {
                        rejection: arrived(MAY_HAVE_ARRIVED.to_owned()),
                        current: None,
                    };
                    // In this order. If Fettle quits in between, the user is asked once more.
                    self.changed.extend(self.store.settle(change, outcome)?);
                    self.store.begin_attempt(change)?;
                    return Ok(None);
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
            let added = self.jira.add_comment(id, comment, &mark).await;
            let comment = added.map_err(Failure::adding)?;
            return Ok(Some(Outcome::Applied(Some(comment))));
        }
        if comment.parent_id.is_some() {
            let added = self.jira.add_internal_comment_at_once(id, comment, &mark);
            let reply = added.await.map_err(Failure::adding)?;
            return self.check_reply(change, comment, reply).await.map(Some);
        }
        match self.jira.add_internal_comment(id, body, &mark).await {
            Ok(sent) => self.format_comment(change, &sent, body).await.map(Some),
            Err(JiraError::RequestFailed { status: 404, .. }) => {
                let sent = self
                    .jira
                    .add_internal_comment_at_once(id, comment, &mark)
                    .await
                    .map_err(Failure::adding)?;
                Ok(Some(Outcome::Applied(Some(sent))))
            }
            Err(error) if error.is_refusal() => Ok(Some(Outcome::Rejected {
                rejection: refusal(format!(
                    "Jira did not accept this as an internal comment, so it was not sent. {error}"
                )),
                current: None,
            })),
            Err(error) => Err(Failure::unknown(error)),
        }
    }

    /// Nothing documents that Jira keeps a reply internal. If it ever stops doing so, customers must
    /// not find the reply later.
    async fn check_reply(
        &mut self,
        change: &Change,
        sent: &NewComment,
        reply: Comment,
    ) -> Result<Outcome, Failure> {
        let issue_id = &change.issue_id;
        let is_as_wanted = sent.parent_id.is_none()
            || sent.audience == Some(Audience::Customers)
            || reply.is_internal;
        if is_as_wanted {
            return Ok(Outcome::Applied(Some(reply)));
        }
        // Another attempt could publish it once more, so there is none on its own, not even if the
        // next request fails or Fettle quits before it saves the rejection.
        self.store.note_arrival(change)?;
        // Without customers, Jira calls every comment public.
        let has_customers = self.has_customers(issue_id).await;
        if !has_customers.map_err(Failure::unknown)? {
            return Ok(Outcome::Applied(Some(reply)));
        }
        let rejection = match self.jira.delete_comment(issue_id, &reply.id).await {
            Ok(()) => refusal(format!(
                "{NOT_INTERNAL}, so Fettle has removed it again. Write it in Jira instead."
            )),
            Err(error) => arrived(format!(
                "{NOT_INTERNAL}, and Fettle could not remove it. Delete it there. {error}"
            )),
        };
        Ok(Outcome::Rejected {
            rejection,
            current: None,
        })
    }

    /// The second half of sending an internal comment.
    async fn format_comment(
        &mut self,
        change: &Change,
        comment_id: &str,
        body: &Value,
    ) -> Result<Outcome, Failure> {
        // Before the request, because a quit or another login can cut it off.
        self.store.note_arrival(change)?;
        self.jira
            .format_internal_comment(&change.issue_id, comment_id, body, &change.mark())
            .await
            .map(|comment| Outcome::Applied(Some(comment)))
            .map_err(|error| Failure {
                error: error.into(),
                arrival: Arrival::Unformatted,
            })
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
    async fn send_comment_text(
        &mut self,
        change: &Change,
        text: &CommentText,
    ) -> Result<Option<Outcome>, Failure> {
        let id = &change.issue_id;
        let comment = self.jira.comment(id, &text.id).await?;
        let is_gone = comment.is_none();
        let is_internal = comment.as_ref().is_none_or(|comment| comment.is_internal);
        let in_jira = Edit::CommentText(CommentText {
            id: text.id.clone(),
            body: comment.map(|comment| comment.body),
            is_internal,
        });
        let is_done = change.edit.is_same_value(Some(&in_jira));
        let is_published = text.body.is_some() && text.is_internal && !is_internal;
        let has_changed = is_gone || !in_jira.is_same_value(change.before.as_ref());
        if is_done || has_changed || is_published {
            // Fails when the comment is only missing because the user cannot see the issue.
            let current = Box::new(self.jira.issue(id).await?);
            return Ok(Some(if is_done {
                Outcome::Confirmed(current)
            } else {
                let reasons = [
                    has_changed.then(|| conflict(&in_jira)),
                    is_published.then(|| "Customers can read this comment now.".to_owned()),
                ];
                Outcome::Rejected {
                    rejection: Rejection {
                        is_conflict: true,
                        in_jira: Some(Box::new(in_jira)),
                        ..refusal(reasons.into_iter().flatten().collect::<Vec<_>>().join(" "))
                    },
                    current: Some(current),
                }
            }));
        }
        if !self.store.begin_attempt(change)? {
            return Ok(None);
        }
        match &text.body {
            Some(body) => {
                let changed = self
                    .jira
                    .change_comment(id, &text.id, body, text.is_internal);
                changed.await?;
            }
            None => self.jira.delete_comment(id, &text.id).await?,
        }
        Ok(Some(Outcome::Applied(None)))
    }

    /// Returns `None` when the user has replaced the change in the meantime.
    async fn send_field(
        &mut self,
        change: &Change,
        user_id: &str,
    ) -> Result<Option<Outcome>, Failure> {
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
            let sent = match &change.edit {
                Edit::Watching(is_watching) => self.jira.watch(id, user_id, *is_watching).await,
                edit => self.jira.edit(id, edit).await,
            };
            return match confirm(&self.jira, id, &change.edit, sent).await {
                Ok(()) => Ok(Some(Outcome::Applied(None))),
                // Its form can say that Jira lets the user change nothing.
                Err(error) if error.is_refusal() => Ok(Some(Outcome::Rejected {
                    rejection: Arrival::Nothing.explain(error),
                    current: Some(Box::new(current)),
                })),
                Err(error) => Err(error.into()),
            };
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
            let edit = filled.into();
            let sent = self.jira.edit(id, &edit).await;
            confirm(&self.jira, id, &edit, sent).await?;
        }
        if let Some(transition) = transition {
            let new = NewStatus {
                fields,
                ..new.clone()
            };
            let sent = self.jira.change_status(id, &transition.id, &new).await;
            confirm(&self.jira, id, &change.edit, sent).await?;
        } else if let Some(resolution) = &new.resolution
            && current
                .resolution
                .as_ref()
                .is_none_or(|now| now.id != resolution.id)
        {
            let sent = self.jira.change_resolution(id, resolution).await;
            confirm(&self.jira, id, &change.edit, sent).await?;
        }
        Ok(Some(Outcome::Applied(None)))
    }
}

/// Asks Jira whether it has the edit when the answer to it does not say so.
async fn confirm(
    jira: &JiraClient,
    issue_id: &str,
    edit: &Edit,
    sent: Result<(), JiraError>,
) -> Result<(), JiraError> {
    match sent {
        Err(JiraError::Unconfirmed) if edit.is_in(&jira.issue(issue_id).await?) => Ok(()),
        sent => sent,
    }
}

/// For a comment that must not become a second one.
fn arrived(reason: String) -> Rejection {
    Rejection {
        has_arrived: true,
        ..refusal(reason)
    }
}

fn refusal(reason: String) -> Rejection {
    Rejection {
        reason,
        is_conflict: false,
        is_incomplete: false,
        has_arrived: false,
        in_jira: None,
    }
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
    // A change of the status sets both. Before that, the resolution only counts if the user has
    // started with one.
    let started_with_one = before.is_some_and(|before| before.resolution.is_some());
    if (status.id == new.id || started_with_one)
        && let (Some(chosen), Some(now)) = (&new.resolution, &current.resolution)
        && chosen.id != now.id
        && before.is_none_or(|before| !before.has_resolution(now))
    {
        return Some(Edit::Status(NewStatus {
            resolution: Some(now.clone()),
            ..status.clone().into()
        }));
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
        // The workflow can have set it as well.
        Edit::Status(NewStatus {
            resolution: Some(resolution),
            ..
        }) => return format!("The issue already has the resolution {}.", resolution.name),
        Edit::Status(new) => format!("changed the status to {}", new.name),
        Edit::Assignee(Some(person)) => format!("assigned it to {}", person.name),
        Edit::Assignee(None) => "removed the assignee".to_owned(),
        Edit::Summary(summary) => format!("changed the summary to \"{summary}\""),
        Edit::Description(_) => "changed the description".to_owned(),
        Edit::CommentText(CommentText { body: Some(_), .. }) => "changed the comment".to_owned(),
        Edit::CommentText(CommentText { body: None, .. }) => "deleted the comment".to_owned(),
        Edit::Priority(Some(priority)) => format!("changed the priority to {}", priority.name),
        Edit::Priority(None) => "removed the priority".to_owned(),
        Edit::Due(Some(due)) => format!("changed the due date to {due}"),
        Edit::Due(None) => "removed the due date".to_owned(),
        Edit::Parent(Some(parent)) => format!("moved it to {}", parent.key),
        Edit::Parent(None) => "removed the parent".to_owned(),
        Edit::Field(FieldEdit { field, value }) => match value {
            None => format!("emptied {}", field.name),
            // Without a long one, such as an address. The reason has to fit on the screen.
            Some(value) => match value.short_text().filter(|text| text.len() <= 255) {
                Some(text) => format!("changed {} to {text}", field.name),
                None => format!("changed {}", field.name),
            },
        },
        Edit::Comment(_) | Edit::Labels(_) | Edit::Entries(_) | Edit::Watching(_) => {
            "changed it".to_owned()
        }
    };
    format!("Someone else {what}.")
}
