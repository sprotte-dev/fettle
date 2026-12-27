//! The queue of changes that Jira does not have yet. It is part of the database, so it survives
//! a restart.

use jiff::Timestamp;
use rusqlite::{Connection, OptionalExtension, Row, Transaction, TransactionBehavior, params};

use super::{Store, StoreError, SyncState, issue_in_jira, json, read_json, read_time, sync_state};
use crate::{
    change::{Change, Changes, Edit, RejectedChange, Rejection},
    issue::{Comment, IssueDetails},
};

/// How sending a change ended.
#[derive(Debug)]
pub(crate) enum Outcome {
    /// Jira has the change now.
    Applied,
    Commented(Comment),
    Rejected {
        rejection: Rejection,
        /// The issue as it is in Jira, when known.
        current: Option<Box<IssueDetails>>,
    },
}

impl Store {
    /// Saves an edit, to be shown at once and sent to Jira later.
    pub fn change(&mut self, issue_id: &str, edit: Edit) -> Result<(), StoreError> {
        let transaction = self.write()?;
        add(&transaction, issue_id, edit)?;
        Ok(transaction.commit()?)
    }

    /// Tries a rejected change once more, now on top of what Jira has.
    pub fn retry_change(&mut self, id: i64) -> Result<(), StoreError> {
        let transaction = self.write()?;
        let change = transaction
            .query_row(
                "SELECT * FROM changes WHERE id = ?1 AND rejection IS NOT NULL",
                [id],
                read_change,
            )
            .optional()?;
        match change {
            // It keeps its mark, in case Jira has it after all.
            Some(change) if matches!(change.edit, Edit::Comment(_)) => {
                transaction.execute(
                    "UPDATE changes SET rejection = NULL, attempts = 1 WHERE id = ?1",
                    [id],
                )?;
            }
            Some(change) => add(&transaction, &change.issue_id, change.edit)?,
            None => {}
        }
        Ok(transaction.commit()?)
    }

    /// Forgets a rejected change.
    pub fn discard_change(&mut self, id: i64) -> Result<(), StoreError> {
        self.db.execute(
            "DELETE FROM changes WHERE id = ?1 AND rejection IS NOT NULL",
            [id],
        )?;
        Ok(())
    }

    /// Takes the write lock first, so that nothing changes between reading and writing.
    fn write(&mut self) -> rusqlite::Result<Transaction<'_>> {
        self.db
            .transaction_with_behavior(TransactionBehavior::Immediate)
    }

    pub fn changes(&self) -> Result<Changes, StoreError> {
        let Some(SyncState { account, .. }) = self.sync_state()? else {
            return Ok(Changes::default());
        };
        let mut query = self.db.prepare(
            "SELECT * FROM changes WHERE rejection IS NOT NULL AND account = ?1 ORDER BY id",
        )?;
        let rejected = query
            .query_map([&account], |row| {
                let change = read_change(row)?;
                Ok(RejectedChange {
                    id: change.id,
                    issue_key: change.issue_key,
                    edit: change.edit,
                    rejection: read_json(row, "rejection")?,
                })
            })?
            .collect::<Result<_, _>>()?;
        Ok(Changes {
            waiting: unsent(&self.db, &account)?.len(),
            rejected,
        })
    }

    /// The oldest change that still has to be sent with this login. Changes made with another
    /// login wait until the user returns to it.
    pub(crate) fn next_change(&self, account: &str) -> Result<Option<Change>, StoreError> {
        let change = self
            .db
            .query_row(
                "SELECT * FROM changes WHERE rejection IS NULL AND account = ?1
                 ORDER BY id LIMIT 1",
                [account],
                read_change,
            )
            .optional()?;
        Ok(change)
    }

    /// Notes that the change is about to be sent. Returns `false` when the user has replaced or
    /// withdrawn it in the meantime.
    pub(crate) fn begin_attempt(&mut self, change: &Change) -> Result<bool, StoreError> {
        let rows = self.db.execute(
            "UPDATE changes SET attempts = max(attempts, 1) WHERE id = ?1 AND edit = ?2",
            params![change.id, json(&change.edit)],
        )?;
        Ok(rows > 0)
    }

    /// Counts a failure that may be caused by the change itself.
    pub(crate) fn count_failure(&self, change: &Change) -> Result<(), StoreError> {
        self.db.execute(
            "UPDATE changes SET attempts = attempts + 1 WHERE id = ?1",
            [change.id],
        )?;
        Ok(())
    }

    /// Takes a sent change out of the queue and moves it to the saved issue, so that it stays
    /// visible.
    pub(crate) fn settle(&mut self, change: &Change, outcome: Outcome) -> Result<(), StoreError> {
        let transaction = self.write()?;
        // After a switch to another account, the saved issues are still those of the old one, and
        // their IDs can be the same.
        let is_saved_account =
            sync_state(&transaction)?.is_some_and(|state| state.account == change.account);
        if let Outcome::Rejected { rejection, current } = outcome {
            if let Some(current) = current.filter(|_| is_saved_account) {
                super::save_issue(&transaction, &current)?;
            }
            // The user has already picked something else, so only that still matters. It now
            // builds on what the rejected change was meant to replace.
            let later = unsent(&transaction, &change.account)?
                .into_iter()
                .find(|later| later.id > change.id && later.is_about_the_same(change));
            if let Some(later) = later {
                transaction.execute(
                    "UPDATE changes SET before = ?2 WHERE id = ?1",
                    params![later.id, change.before.as_ref().map(json)],
                )?;
                transaction.execute("DELETE FROM changes WHERE id = ?1", [change.id])?;
                return Ok(transaction.commit()?);
            }
            // An edit the user has replaced in the meantime gets its own attempt.
            transaction.execute(
                "UPDATE changes SET rejection = ?3 WHERE id = ?1 AND edit = ?2",
                params![change.id, json(&change.edit), json(&rejection)],
            )?;
            return Ok(transaction.commit()?);
        }

        let rows = transaction.execute(
            "DELETE FROM changes WHERE id = ?1 AND edit = ?2",
            params![change.id, json(&change.edit)],
        )?;
        let saved = issue_in_jira(&transaction, &change.issue_id)?;
        if let Some(mut details) = saved.filter(|_| rows > 0 && is_saved_account) {
            change.edit.apply_to(&mut details.issue);
            if let Outcome::Commented(comment) = outcome
                && !details.comments.iter().any(|known| known.id == comment.id)
            {
                details.comments.push(comment);
                details.comment_count += 1;
            }
            super::save_issue(&transaction, &details)?;
        }
        Ok(transaction.commit()?)
    }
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

fn add(db: &Connection, issue_id: &str, edit: Edit) -> Result<(), StoreError> {
    let (Some(SyncState { account, .. }), Some(IssueDetails { issue, .. })) =
        (sync_state(db)?, issue_in_jira(db, issue_id)?)
    else {
        return Err(StoreError::UnknownIssue);
    };
    let new = Change {
        id: 0,
        before: edit.current(&issue),
        account,
        issue_id: issue.id,
        issue_key: issue.key,
        edit,
        attempts: 0,
        created: Timestamp::now(),
    };

    // A new decision replaces an earlier one that did not work out.
    let mut query = db.prepare(
        "SELECT * FROM changes WHERE rejection IS NOT NULL AND account = ?1 AND issue_id = ?2",
    )?;
    let rejected: Vec<Change> = query
        .query_map([&new.account, &new.issue_id], read_change)?
        .collect::<Result<_, _>>()?;
    for change in rejected.iter().filter(|c| c.is_about_the_same(&new)) {
        db.execute("DELETE FROM changes WHERE id = ?1", [change.id])?;
    }

    let earlier = unsent(db, &new.account)?
        .into_iter()
        .rfind(|change| change.is_about_the_same(&new));
    let before = match earlier {
        // Jira never sees the earlier edit, only the latest one.
        Some(earlier) if earlier.attempts == 0 => {
            if new.edit.is_same_value(earlier.before.as_ref()) {
                db.execute("DELETE FROM changes WHERE id = ?1", [earlier.id])?;
            } else {
                db.execute(
                    "UPDATE changes SET edit = ?2 WHERE id = ?1",
                    params![earlier.id, json(&new.edit)],
                )?;
            }
            return Ok(());
        }
        Some(earlier) => Some(earlier.edit),
        None => new.before,
    };
    if new.edit.is_same_value(before.as_ref()) {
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

fn read_change(row: &Row) -> rusqlite::Result<Change> {
    Ok(Change {
        id: row.get("id")?,
        account: row.get("account")?,
        issue_id: row.get("issue_id")?,
        issue_key: row.get("issue_key")?,
        edit: read_json(row, "edit")?,
        before: read_json(row, "before")?,
        attempts: row.get("attempts")?,
        created: read_time(row, "created_ms")?,
    })
}
