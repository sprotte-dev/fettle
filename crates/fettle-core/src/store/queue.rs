//! The queue of changes that Jira does not have yet. It is part of the database, so it survives
//! a restart.

use std::{
    collections::{BTreeSet, HashSet},
    slice,
};

use jiff::{SignedDuration, Timestamp};
use rusqlite::{Connection, OptionalExtension, Row, params};

use super::{
    Changed, Store, StoreError, SyncState,
    issues::{expect_account, issue_in_jira, save_all},
    json,
    lists::add_to_list,
    read_json, read_time,
    releases::{move_issue, touched_by},
    sync_state,
};
use crate::{
    change::{Change, Changes, Edit, RejectedChange, Rejection},
    issue::{Comment, IssueDetails, Person},
    list::ListId,
};

/// How sending a change ended.
#[derive(Debug)]
pub(crate) enum Outcome {
    /// Jira has the change now. A comment comes back as Jira shows it.
    Applied(Option<Comment>),
    /// Jira already had this field value when we checked it before sending.
    Confirmed(Box<IssueDetails>),
    Rejected {
        rejection: Rejection,
        /// The issue as it is in Jira, when known.
        current: Option<Box<IssueDetails>>,
    },
}

impl Store {
    /// Saves an edit, to be shown at once and sent to Jira later.
    pub fn change(&mut self, issue_id: &str, edit: Edit) -> Result<(), StoreError> {
        self.change_from(issue_id, edit, None)
    }

    /// Like `change`, with what the field contained when the user began to edit it. A sync may
    /// have brought in the change of someone else since then, which must not go unnoticed.
    pub fn change_from(
        &mut self,
        issue_id: &str,
        edit: Edit,
        before: Option<Edit>,
    ) -> Result<(), StoreError> {
        let transaction = self.write()?;
        add(&transaction, issue_id, edit, before)?;
        Ok(transaction.commit()?)
    }

    /// The account that supplied the issue ID may have changed in another process.
    pub fn change_for(
        &mut self,
        account: &str,
        issue_id: &str,
        edit: Edit,
        before: Option<Edit>,
    ) -> Result<(), StoreError> {
        let transaction = self.write()?;
        expect_account(&transaction, account)?;
        add(&transaction, issue_id, edit, before)?;
        Ok(transaction.commit()?)
    }

    /// Tries a rejected change once more, now on top of what Jira has. A status with fields only
    /// replaces what the user knows about. Another change to the same text has to be sent first.
    pub fn retry_change(&mut self, id: i64) -> Result<(), StoreError> {
        self.retry_changes(&[id])
    }

    /// Like `retry_change` for several changes. Either all of them wait again or none.
    pub fn retry_changes(&mut self, ids: &[i64]) -> Result<(), StoreError> {
        let transaction = self.write()?;
        for &id in ids {
            retry(&transaction, id)?;
        }
        Ok(transaction.commit()?)
    }

    /// Fails while the user cannot edit a rejected change, because that would replace another
    /// change to the same text that still waits.
    pub fn expect_editable(&self, id: i64) -> Result<(), StoreError> {
        match rejected_change(&self.db, id)? {
            Some(change) => expect_no_waiting_text(&self.db, &change),
            None => Ok(()),
        }
    }

    /// Forgets a rejected change.
    pub fn discard_change(&mut self, id: i64) -> Result<(), StoreError> {
        self.db.execute(
            "DELETE FROM changes WHERE id = ?1 AND rejection IS NOT NULL
             AND account = (SELECT account FROM sync)",
            [id],
        )?;
        Ok(())
    }

    pub fn changes(&self) -> Result<Changes, StoreError> {
        Ok(self.account_changes()?.1)
    }

    /// The account and both parts of its queue must agree even if sync rejects a change now.
    pub(crate) fn account_changes(&self) -> Result<(Option<String>, Changes), StoreError> {
        let snapshot = self.db.unchecked_transaction()?;
        let Some(SyncState { account, .. }) = sync_state(&snapshot)? else {
            return Ok((None, Changes::default()));
        };
        let mut query = snapshot.prepare(
            "SELECT *, rejection IS NULL AS waiting FROM changes WHERE account = ?1 ORDER BY id",
        )?;
        let mut rows = query.query([&account])?;
        let mut changes = Changes::default();
        while let Some(row) = rows.next()? {
            // Still report malformed waiting edits, without keeping them all in memory.
            let change = read_change(row)?;
            if row.get("waiting")? {
                changes.waiting += 1;
            } else {
                changes.rejected.push(RejectedChange {
                    id: change.id,
                    issue_id: change.issue_id,
                    issue_key: change.issue_key,
                    edit: change.edit,
                    before: change.before,
                    rejection: read_json(row, "rejection")?,
                });
            }
        }
        Ok((Some(account), changes))
    }

    /// The oldest change that still has to be sent with this login. Changes made with another
    /// login wait until the user returns to it.
    ///
    /// Leaves out these issues with all their changes, because those have to keep their order.
    pub(crate) fn next_change(
        &self,
        account: &str,
        except: &HashSet<String>,
    ) -> Result<Option<Change>, StoreError> {
        let change = self
            .db
            .query_row(
                "SELECT * FROM changes WHERE rejection IS NULL AND account = ?1
                 AND issue_id NOT IN (SELECT value FROM json_each(?2))
                 ORDER BY id LIMIT 1",
                params![account, json(except)],
                read_change,
            )
            .optional()?;
        Ok(change)
    }

    /// Notes that the change is about to be sent. Returns `false` when the user has replaced or
    /// withdrawn it in the meantime.
    pub(crate) fn begin_attempt(&mut self, change: &Change) -> Result<bool, StoreError> {
        let rows = self.db.execute(
            "UPDATE changes SET may_have_arrived = 1 WHERE id = ?1 AND revision = ?2",
            [change.id, change.revision],
        )?;
        Ok(rows > 0)
    }

    /// Notes that Jira has the comment for certain, although sending it is not complete.
    pub(crate) fn note_arrival(&self, change: &Change) -> Result<(), StoreError> {
        self.db.execute(
            "UPDATE changes SET may_have_arrived = 2 WHERE id = ?1 AND revision = ?2",
            [change.id, change.revision],
        )?;
        Ok(())
    }

    /// Counts a failure that may be caused by the change itself. Returns `false` when the user has
    /// replaced or withdrawn it in the meantime.
    pub(crate) fn count_failure(&self, change: &Change) -> Result<bool, StoreError> {
        let rows = self.db.execute(
            "UPDATE changes SET attempts = attempts + 1 WHERE id = ?1 AND revision = ?2",
            [change.id, change.revision],
        )?;
        Ok(rows > 0)
    }

    /// Takes a sent change out of the queue and moves it to the saved issue, so that it stays
    /// visible.
    pub(crate) fn settle(
        &mut self,
        change: &Change,
        outcome: Outcome,
    ) -> Result<Changed, StoreError> {
        let transaction = self.write()?;
        // After a switch to another account, the saved issues are still those of the old one, and
        // their IDs can be the same.
        let user = sync_state(&transaction)?
            .filter(|state| state.account == change.account)
            .map(|state| state.user);
        let remove = || -> rusqlite::Result<Option<&Person>> {
            let rows = transaction.execute(
                "DELETE FROM changes WHERE id = ?1 AND revision = ?2",
                [change.id, change.revision],
            )?;
            Ok(user.as_ref().filter(|_| rows > 0))
        };
        let releases = touched_by(&transaction, &change.edit)?;
        // The form that comes with an answer can also be about other issues.
        let mut saved = BTreeSet::new();
        match outcome {
            Outcome::Rejected { rejection, current } => {
                // The reason is about `current`, even if a newer version is saved by now.
                let mut in_jira = current;
                if user.is_some() {
                    if let Some(current) = &in_jira {
                        saved = save_all(&transaction, slice::from_ref(current))?;
                    } else {
                        in_jira = issue_in_jira(&transaction, &change.issue_id)?.map(Box::new);
                    }
                }
                reject(&transaction, change, &rejection, in_jira.as_deref())?;
            }
            Outcome::Confirmed(current) => {
                if let Some(user) = remove()? {
                    saved = save_applied(&transaction, &current, user)?;
                    tell_rejected(&transaction, change)?;
                    move_issue(&transaction, &change.issue_id, &releases)?;
                }
            }
            Outcome::Applied(comment) => {
                if let Some(user) = remove()? {
                    saved = apply(&transaction, change, comment, user)?;
                    tell_rejected(&transaction, change)?;
                    move_issue(&transaction, &change.issue_id, &releases)?;
                }
            }
        }
        saved.insert(change.issue_id.clone());
        let mut changed = Changed {
            issues: saved,
            ..Default::default()
        };
        changed.add_lists(&transaction)?;
        // These lists also show unsent changes, and one may have been undone just now.
        changed.lists.insert(ListId::Mine);
        changed
            .lists
            .extend(releases.into_iter().map(|(list, _)| list));
        transaction.commit()?;
        Ok(changed)
    }
}

/// Changes the saved issue like Jira has done. Returns the IDs of the issues that are different now.
fn apply(
    db: &Connection,
    change: &Change,
    comment: Option<Comment>,
    user: &Person,
) -> Result<BTreeSet<String>, StoreError> {
    let Some(mut details) = issue_in_jira(db, &change.issue_id)? else {
        return Ok(BTreeSet::new());
    };
    change.edit.apply_to_details(&mut details);
    if let Edit::CommentText(text) = &change.edit {
        details.change_comment(text, change.created);
    }
    if matches!(change.edit, Edit::Status(_)) {
        details.transitions = None;
    }
    if let Some(comment) = comment {
        if let Some(known) = details.comments.iter_mut().find(|c| c.id == comment.id) {
            // A lookup after a lost response may already have saved Jira's exact version.
            // Formatting an internal comment changes its body but keeps the same ID.
            if known.body == comment.body {
                return save_applied(db, &details, user);
            }
            *known = comment;
        } else {
            details.comments.push(comment);
            details.comment_count += 1;
        }
        // A list can be all we have. Keep the acknowledged comments without claiming that
        // Jira has sent the description or the rest of the discussion.
        if details.details_from.is_none() {
            db.execute(
                "INSERT INTO issue_details (issue_id, comments, comment_count) VALUES (?1, ?2, ?3)
                 ON CONFLICT DO UPDATE SET comments = excluded.comments,
                    comment_count = excluded.comment_count",
                params![
                    change.issue_id,
                    json(&details.comments),
                    details.comment_count
                ],
            )?;
        }
    }
    // The exact time comes with the next answer. Until then, this makes every answer from before
    // the change count as older.
    let updated = details.issue.updated + SignedDuration::from_millis(1);
    if details.details_from == Some(details.issue.updated) {
        details.details_from = Some(updated);
    }
    details.issue.updated = updated;
    save_applied(db, &details, user)
}

fn save_applied(
    db: &Connection,
    details: &IssueDetails,
    user: &Person,
) -> Result<BTreeSet<String>, StoreError> {
    let changed = save_all(db, slice::from_ref(details))?;
    // It stays in the user's list, even if the next sync fails.
    if details
        .issue
        .assignee
        .as_ref()
        .is_some_and(|person| person.id == user.id)
    {
        add_to_list(db, &ListId::Mine, &details.issue.id)?;
    }
    Ok(changed)
}

/// The status that the user has set now is no change of someone else for those that were rejected.
fn tell_rejected(db: &Connection, change: &Change) -> Result<(), StoreError> {
    let Edit::Status(new) = &change.edit else {
        return Ok(());
    };
    for mut other in rejected(db, &change.account, &change.issue_id)? {
        if let Some(Edit::Status(before)) = &mut other.before {
            new.add_to(before);
            db.execute(
                "UPDATE changes SET before = ?2 WHERE id = ?1",
                params![other.id, json(&other.before)],
            )?;
        }
    }
    Ok(())
}

fn retry(db: &Connection, id: i64) -> Result<(), StoreError> {
    match rejected_change(db, id)? {
        // It keeps its mark, in case Jira has it after all.
        Some(change) if matches!(change.edit, Edit::Comment(_)) => {
            db.execute(
                "UPDATE changes SET rejection = NULL, attempts = 0,
                    may_have_arrived = MAX(may_have_arrived, 1)
                 WHERE id = ?1",
                [id],
            )?;
        }
        Some(mut change) => {
            // `add` lets the latest edit win, but this one is not the latest.
            expect_no_waiting_text(db, &change)?;
            let in_jira: Option<Edit> = db.query_row(
                "SELECT rejection -> '$.inJira' AS in_jira FROM changes WHERE id = ?1",
                [id],
                |row| read_json(row, "in_jira"),
            )?;
            db.execute("DELETE FROM changes WHERE id = ?1", [id])?;
            // The user knows by now who can read it.
            if let (Edit::CommentText(new), Some(Edit::CommentText(known))) =
                (&mut change.edit, &in_jira)
            {
                new.is_internal = known.is_internal;
            }
            let before = match change.edit {
                Edit::Status(_) => change.before,
                // Without an answer from Jira, nobody else has changed it.
                Edit::CommentText(_) => in_jira.or(change.before),
                _ => None,
            };
            add(db, &change.issue_id, change.edit, before)?;
        }
        None => {}
    }
    Ok(())
}

fn reject(
    db: &Connection,
    change: &Change,
    rejection: &Rejection,
    in_jira: Option<&IssueDetails>,
) -> Result<(), StoreError> {
    // The user may have picked something else already, so only that still matters. It now builds
    // on what the rejected change was meant to replace.
    let later = unsent_of(db, &change.account, &change.issue_id)?
        .into_iter()
        .find(|later| later.id > change.id && later.is_about_the_same(change));
    let known = |is_conflict| {
        let mut before = change.before.clone();
        if let (Edit::Status(new), Some(Edit::Status(before)), Some(in_jira)) =
            (&change.edit, &mut before, in_jira)
        {
            new.after_refusal(before, in_jira, is_conflict);
        }
        before
    };
    if let Some(later) = later {
        let before = match &change.edit {
            Edit::Status(new) => new.before_both(known(false), later.before),
            _ => change.before.clone(),
        };
        db.execute(
            "UPDATE changes SET before = ?2 WHERE id = ?1",
            params![later.id, before.as_ref().map(json)],
        )?;
        if !change.edit.would_get_lost(&later.edit, in_jira) {
            db.execute("DELETE FROM changes WHERE id = ?1", [change.id])?;
            return Ok(());
        }
    }
    // An edit the user has replaced in the meantime gets its own attempt.
    db.execute(
        "UPDATE changes SET rejection = ?3, before = ?4 WHERE id = ?1 AND revision = ?2",
        params![
            change.id,
            change.revision,
            json(rejection),
            known(rejection.is_conflict).as_ref().map(json),
        ],
    )?;
    Ok(())
}

/// All unsent changes of the account, oldest first.
pub(super) fn unsent(db: &Connection, account: &str) -> Result<Vec<Change>, StoreError> {
    let mut query =
        db.prepare("SELECT * FROM changes WHERE rejection IS NULL AND account = ?1 ORDER BY id")?;
    let changes = query
        .query_map([account], read_change)?
        .collect::<Result<_, _>>()?;
    Ok(changes)
}

/// Like `unsent`, for one issue. Many others can wait at the same time.
fn unsent_of(db: &Connection, account: &str, issue_id: &str) -> Result<Vec<Change>, StoreError> {
    let mut query = db.prepare_cached(
        "SELECT * FROM changes WHERE rejection IS NULL AND account = ?1 AND issue_id = ?2
         ORDER BY id",
    )?;
    let changes = query
        .query_map([account, issue_id], read_change)?
        .collect::<Result<_, _>>()?;
    Ok(changes)
}

fn expect_no_waiting_text(db: &Connection, change: &Change) -> Result<(), StoreError> {
    let is_waiting = unsent_of(db, &change.account, &change.issue_id)?
        .iter()
        .any(|other| other.edit.is_about_the_same_text(&change.edit));
    if is_waiting {
        return Err(StoreError::TextWaiting);
    }
    Ok(())
}

fn rejected_change(db: &Connection, id: i64) -> rusqlite::Result<Option<Change>> {
    db.query_row(
        "SELECT changes.* FROM changes JOIN sync USING (account)
         WHERE changes.id = ?1 AND rejection IS NOT NULL",
        [id],
        read_change,
    )
    .optional()
}

fn rejected(db: &Connection, account: &str, issue_id: &str) -> Result<Vec<Change>, StoreError> {
    let mut query = db.prepare(
        "SELECT * FROM changes WHERE rejection IS NOT NULL AND account = ?1 AND issue_id = ?2",
    )?;
    let changes = query
        .query_map([account, issue_id], read_change)?
        .collect::<Result<_, _>>()?;
    Ok(changes)
}

pub(super) fn add(
    db: &Connection,
    issue_id: &str,
    mut edit: Edit,
    before: Option<Edit>,
) -> Result<(), StoreError> {
    stay_internal(&mut edit, before.as_ref());
    let (Some(SyncState { account, .. }), Some(details)) =
        (sync_state(db)?, issue_in_jira(db, issue_id)?)
    else {
        return Err(StoreError::UnknownIssue);
    };
    let unsent = unsent_of(db, &account, &details.issue.id)?;
    // The user already sees what they have filled in for a status, and can change it again.
    let mut shown = details.clone();
    if !matches!(edit, Edit::Status(_)) {
        for change in unsent
            .iter()
            .filter(|other| matches!(other.edit, Edit::Status(_)))
        {
            change.edit.apply_to_details(&mut shown);
        }
    }
    let mut new = Change {
        id: 0,
        before: before.or_else(|| edit.current(&shown)),
        account,
        issue_id: details.issue.id.clone(),
        issue_key: details.issue.key.clone(),
        edit,
        revision: 0,
        attempts: 0,
        may_have_arrived: false,
        has_arrived: false,
        created: Timestamp::now(),
    };

    // A new decision replaces an earlier one that did not work out, but never a text or what was
    // filled in for a status.
    let is_replaced = |change: &&Change| {
        change.is_about_the_same(&new) && !change.edit.would_get_lost(&new.edit, Some(&details))
    };
    for change in rejected(db, &new.account, &new.issue_id)?
        .iter()
        .filter(is_replaced)
    {
        db.execute("DELETE FROM changes WHERE id = ?1", [change.id])?;
    }

    let newest_entries = unsent
        .iter()
        .rfind(|change| change.edit.has_entries_of_same_field(&new.edit))
        .map(|change| change.id);
    let mut waiting: Vec<_> = unsent
        .into_iter()
        .filter(|change| change.is_about_the_same(&new))
        .collect();
    // Jira never sees this one, only the new edit. Entries can be needed by what the user has done
    // since, for example when a field must not be empty.
    let replaced = waiting.pop_if(|change| {
        !change.may_have_arrived && newest_entries.is_none_or(|id| id == change.id)
    });
    let earlier = waiting.pop();
    for queued in replaced.iter().chain(&earlier) {
        stay_internal(&mut new.edit, Some(&queued.edit));
    }
    // What the user knows about a status can be out of date, above all after a rejection. So it is
    // only left out if the issue gets it anyway.
    let is_needless = |edit: &Edit, before: Option<&Edit>| {
        let comes_anyway = match (edit, &earlier) {
            (Edit::Status(_), Some(earlier)) => edit.is_same_value(Some(&earlier.edit)),
            (Edit::Status(new), None) => {
                edit.is_in(&details) && (new.fields.is_empty() || details.is_current())
            }
            // A comment in between can change it.
            (Edit::Watching(_), _) => false,
            _ => true,
        };
        comes_anyway && edit.is_same_value(before)
    };
    let replaced = match replaced {
        // Jira lets people watch what they comment on, so the last choice has to come after a
        // comment that was written in between. The same goes for entries and a status that fills in
        // their field.
        Some(replaced) if matches!(new.edit, Edit::Watching(_) | Edit::Entries(_)) => {
            db.execute("DELETE FROM changes WHERE id = ?1", [replaced.id])?;
            None
        }
        replaced => replaced,
    };
    if let Some(replaced) = replaced {
        let mut before = replaced.before;
        // What the user has filled in for the earlier status still belongs into the issue.
        if let (Edit::Status(latest), Edit::Status(replaced)) = (&mut new.edit, replaced.edit) {
            before = replaced.before_both(before, new.before);
            latest.keep(replaced.fields);
        }
        if is_needless(&new.edit, before.as_ref()) {
            db.execute("DELETE FROM changes WHERE id = ?1", [replaced.id])?;
        } else {
            db.execute(
                "UPDATE changes SET edit = ?2, before = ?3, revision = revision + 1, attempts = 0
                 WHERE id = ?1",
                params![replaced.id, json(&new.edit), before.as_ref().map(json)],
            )?;
        }
        return Ok(());
    }
    let before = match earlier.as_ref().map(|earlier| &earlier.edit) {
        Some(edit @ Edit::Status(status)) => status.before_both(Some(edit.clone()), new.before),
        Some(edit) => Some(edit.clone()),
        None => new.before,
    };
    if is_needless(&new.edit, before.as_ref()) {
        return Ok(());
    }
    db.execute(
        "INSERT INTO changes (account, issue_id, issue_key, edit, before, created_ms)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
        params![
            new.account,
            new.issue_id,
            new.issue_key,
            json(&new.edit),
            before.as_ref().map(json),
            new.created.as_millisecond(),
        ],
    )?;
    Ok(())
}

/// A text that was begun for the team stays one until the user knows that customers can read it.
fn stay_internal(new: &mut Edit, known: Option<&Edit>) {
    if let (Edit::CommentText(new), Some(Edit::CommentText(known))) = (new, known) {
        new.is_internal |= known.is_internal;
    }
}

fn read_change(row: &Row) -> rusqlite::Result<Change> {
    Ok(Change {
        id: row.get("id")?,
        account: row.get("account")?,
        issue_id: row.get("issue_id")?,
        issue_key: row.get("issue_key")?,
        edit: read_json(row, "edit")?,
        before: read_json(row, "before")?,
        revision: row.get("revision")?,
        attempts: row.get("attempts")?,
        may_have_arrived: row.get("may_have_arrived")?,
        has_arrived: row.get::<_, i64>("may_have_arrived")? == 2,
        created: read_time(row, "created_ms")?,
    })
}
