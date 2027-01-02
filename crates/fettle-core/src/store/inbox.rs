//! What others have done, and whether the user has seen it.

use std::collections::{BTreeMap, BTreeSet, HashMap, HashSet};

use jiff::Timestamp;
use rusqlite::{Connection, OptionalExtension, Row, params};

use super::{
    Changed, Store, StoreError,
    issues::{read_issues, save_all},
    json,
    lists::{account, remove_unused_issues, set_list, set_list_state},
    pictures::save_pictures,
    queue, read_ids, save_setting, setting, sync_state,
};
use crate::{
    inbox::{Alert, Event, InboxItem, News},
    issue::IssueDetails,
    list::{ListId, ListState},
};

/// The setting with the time until which the inbox is complete.
const CHECKED: &str = "inbox";
/// The setting with the last known answer of the user to every issue, by its ID.
const ANSWERS: &str = "inboxAnswers";

/// What the sync has found for the inbox.
pub(crate) struct InboxUpdate {
    /// The issues of the events. Those that are missing here are saved already.
    pub issues: Vec<IssueDetails>,
    /// By issue ID. The ones that are known already keep whether they are read.
    pub events: Vec<(String, Event)>,
    /// When the user has written the latest comment on an issue. They know what was before it.
    pub answered: HashMap<String, Timestamp>,
    /// New issues that Jira could not send. The next look tries them again.
    pub failed: BTreeSet<String>,
    pub checked: Timestamp,
    /// Read events from before this time are removed.
    pub oldest: Timestamp,
    /// The same for unread ones.
    pub oldest_unread: Timestamp,
}

impl Store {
    /// The issues with news, the latest first.
    pub fn inbox(&self) -> Result<Vec<InboxItem>, StoreError> {
        let snapshot = self.db.unchecked_transaction()?;
        let Some(state) = sync_state(&snapshot)? else {
            return Ok(Vec::new());
        };
        let mut events: HashMap<String, Vec<Event>> = HashMap::new();
        let mut query = snapshot.prepare(
            "SELECT issue_id, event, is_read FROM events WHERE account = ?1
             ORDER BY created_ms, id",
        )?;
        let mut rows = query.query([&state.account])?;
        while let Some(row) = rows.next()? {
            let Some(mut event) = read_event(row)? else {
                continue;
            };
            event.is_read = row.get("is_read")?;
            events.entry(row.get("issue_id")?).or_default().push(event);
        }
        let unsent = queue::unsent(&snapshot, &state.account)?;
        let issues = read_issues(
            &snapshot,
            &unsent,
            &state.user,
            "FROM issues WHERE issues.id IN (SELECT issue_id FROM events WHERE account = ?1)",
            [&state.account],
        )?;
        let mut items: Vec<InboxItem> = issues
            .into_iter()
            .filter_map(|issue| {
                let events = events.remove(&issue.id)?;
                Some(InboxItem { issue, events })
            })
            .collect();
        items.sort_by_key(|item| {
            let latest = item.events.last().map(|event| event.created);
            std::cmp::Reverse((latest, item.issue.id.clone()))
        });
        Ok(items)
    }

    /// The number of issues with something in the inbox that the user has not read.
    pub fn unread_issues(&self) -> Result<i64, StoreError> {
        let mut query = self.db.prepare(
            "SELECT issue_id, event FROM events JOIN sync USING (account)
             WHERE NOT is_read AND issue_id IN (SELECT id FROM issues)",
        )?;
        let mut rows = query.query([])?;
        let mut issues: HashSet<String> = HashSet::new();
        while let Some(row) = rows.next()? {
            if read_event(row)?.is_some() {
                issues.insert(row.get("issue_id")?);
            }
        }
        Ok(issues.len() as i64)
    }

    /// Notes that the user has seen these events, or that they want to see them again.
    pub fn mark_events(&mut self, ids: &[String], is_read: bool) -> Result<Changed, StoreError> {
        let current = account(&self.db)?;
        self.mark_events_for(&current, ids, is_read)
    }

    pub fn mark_events_for(
        &mut self,
        expected: &str,
        ids: &[String],
        is_read: bool,
    ) -> Result<Changed, StoreError> {
        let transaction = self.write()?;
        super::issues::expect_account(&transaction, expected)?;
        let marked = transaction.execute(
            "UPDATE events SET is_read = ?3
             WHERE account = ?1 AND is_read != ?3 AND id IN (SELECT value FROM json_each(?2))",
            params![expected, json(&ids), is_read],
        )?;
        transaction.commit()?;
        Ok(if marked > 0 {
            Changed::list(&ListId::Inbox)
        } else {
            Changed::default()
        })
    }

    /// The time until which the inbox is complete. `None` before the first time.
    pub(crate) fn inbox_checked(&self) -> Result<Option<Timestamp>, StoreError> {
        let Some(state) = self.sync_state()? else {
            return Ok(None);
        };
        setting(&self.db, &state.account, CHECKED)
    }

    /// Adds what is new. The first time fills the inbox with events that count as read, because
    /// nobody wants to start with a pile of old news. Returns what the user should hear about.
    pub(crate) fn save_inbox(
        &mut self,
        update: &InboxUpdate,
    ) -> Result<(Changed, Vec<Alert>), StoreError> {
        let transaction = self.write()?;
        let account = account(&transaction)?;
        let is_first = setting::<Timestamp>(&transaction, &account, CHECKED)?.is_none();
        let issues: BTreeMap<_, _> = update
            .issues
            .iter()
            .map(|details| (&details.issue.id, &details.issue))
            .collect();
        let mut changed = Changed::default();
        let mut alerts = Vec::new();
        // The new comments that the user has answered. If someone has edited one of them after that,
        // nobody knows whether the user has seen the mention.
        let mut answered_comments = HashSet::new();

        for (issue_id, event) in &update.events {
            let is_answered = update
                .answered
                .get(issue_id)
                .is_some_and(|answered| event.created <= *answered);
            if let Some(comment_id) = event.edited_comment_id()
                && (is_answered || !answered_comments.contains(comment_id))
                && mentioned_before(&transaction, &account, comment_id)?
            {
                continue;
            }
            let is_read = is_first || is_answered;
            let is_new = transaction.execute(
                "INSERT OR IGNORE INTO events
                    (account, id, issue_id, created_ms, is_read, event)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
                params![
                    account,
                    event.id,
                    issue_id,
                    event.created.as_millisecond(),
                    is_read,
                    json(event)
                ],
            )?;
            if is_new == 0 {
                continue;
            }
            changed.lists.insert(ListId::Inbox);
            if is_answered && let News::Comment { comment_id, .. } = &event.news {
                answered_comments.insert(comment_id.as_str());
            }
            if !is_read
                && event.news.is_urgent()
                && let Some(issue) = issues.get(issue_id)
            {
                alerts.push(Alert {
                    issue_id: issue_id.clone(),
                    key: issue.key.clone(),
                    summary: issue.summary.clone(),
                    event: event.clone(),
                });
            }
        }
        // Every answer counts only once, so that the user can mark older news as unread again.
        let mut answers: HashMap<String, Timestamp> =
            setting(&transaction, &account, ANSWERS)?.unwrap_or_default();
        for (issue_id, answered) in &update.answered {
            if answers.get(issue_id).is_some_and(|known| known >= answered) {
                continue;
            }
            answers.insert(issue_id.clone(), *answered);
            let read = transaction.execute(
                "UPDATE events SET is_read = 1
                 WHERE account = ?1 AND issue_id = ?2 AND created_ms <= ?3 AND NOT is_read",
                params![account, issue_id, answered.as_millisecond()],
            )?;
            if read > 0 {
                changed.lists.insert(ListId::Inbox);
            }
        }
        transaction.execute(
            "DELETE FROM events
             WHERE account = ?1 AND created_ms < iif(is_read, ?2, ?3)",
            params![
                account,
                update.oldest.as_millisecond(),
                update.oldest_unread.as_millisecond()
            ],
        )?;
        let people = update.events.iter().flat_map(|(_, event)| &event.author);
        save_pictures(&transaction, people)?;

        let ids: Vec<String> = read_ids(
            &transaction,
            "SELECT DISTINCT issue_id FROM events WHERE account = ?1",
            [&account],
        )?;
        let state = ListState {
            synced: Some(update.checked),
            outdated: update.failed.clone(),
            ..Default::default()
        };
        let has_other_issues = set_list(&transaction, &ListId::Inbox, &ids)?;
        if set_list_state(&transaction, &ListId::Inbox, &state)? || has_other_issues {
            changed.lists.insert(ListId::Inbox);
        }
        changed.issues = save_all(&transaction, &update.issues)?;
        changed
            .issues
            .extend(remove_unused_issues(&transaction, &account)?);
        changed.add_lists(&transaction)?;
        save_setting(&transaction, &account, CHECKED, &update.checked)?;
        save_setting(&transaction, &account, ANSWERS, &answers)?;
        transaction.commit()?;
        Ok((changed, alerts))
    }

    /// Issues with news that are not saved, for example after a return to this account, or that lack
    /// one of these fields.
    pub(crate) fn missing_in_inbox(&self, fields: &[String]) -> Result<Vec<String>, StoreError> {
        let mut ids: Vec<String> = read_ids(
            &self.db,
            "SELECT DISTINCT issue_id FROM events JOIN sync USING (account)",
            [],
        )?;
        let complete = self.complete_ids(&ids, fields, false)?;
        ids.retain(|id| !complete.contains(id));
        Ok(ids)
    }

    /// Removes the news about issues that Jira does not show the user any more.
    pub(crate) fn forget_events(&self, issue_ids: &[&String]) -> Result<Changed, StoreError> {
        self.db.execute(
            "DELETE FROM events WHERE account = (SELECT account FROM sync)
             AND issue_id IN (SELECT value FROM json_each(?1))",
            [json(&issue_ids)],
        )?;
        Ok(Changed::list(&ListId::Inbox))
    }
}

/// `None` when only a newer version of Fettle knows this kind of news. It stays saved for that
/// version.
fn read_event(row: &Row) -> rusqlite::Result<Option<Event>> {
    let text: String = row.get("event")?;
    Ok(serde_json::from_str(&text).ok())
}

/// Whether the comment has mentioned the user already when Fettle first saw it.
fn mentioned_before(db: &Connection, account: &str, comment_id: &str) -> Result<bool, StoreError> {
    let known: Option<Event> = db
        .query_row(
            "SELECT event FROM events WHERE account = ?1 AND id = ?2",
            [account, &format!("comment:{comment_id}")],
            read_event,
        )
        .optional()?
        .flatten();
    Ok(known.is_some_and(|event| event.news.is_urgent()))
}

/// Removes the news of the current account. The next login starts with a new inbox.
pub(super) fn forget_inbox(db: &Connection) -> Result<(), StoreError> {
    db.execute(
        "DELETE FROM events WHERE account = (SELECT account FROM sync)",
        [],
    )?;
    db.execute(
        "DELETE FROM settings
         WHERE name IN (?1, ?2) AND account = (SELECT account FROM sync)",
        [CHECKED, ANSWERS],
    )?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use jiff::SignedDuration;

    use super::*;
    use crate::{issue::Person, store::SyncState};

    #[test]
    fn old_news_disappear_and_unread_ones_later() {
        let folder = tempfile::TempDir::new().unwrap();
        let mut store = Store::open(&folder.path().join("fettle.db")).unwrap();
        let now = Timestamp::now();
        let days_ago = |days: i64| now - SignedDuration::from_hours(24 * days);
        store
            .apply(&crate::store::Update {
                mine: Vec::new(),
                in_sprint: Vec::new(),
                issues: Vec::new(),
                state: SyncState {
                    account: "demo".into(),
                    site: "https://example.atlassian.net".into(),
                    user: Person {
                        id: "me".into(),
                        name: "Me".into(),
                        picture: None,
                    },
                    synced: now,
                    fully_synced: now,
                },
            })
            .unwrap();
        let mut save = |events: &[(&str, i64)]| {
            let event = |&(id, days): &(&str, i64)| Event {
                id: id.into(),
                created: days_ago(days),
                author: None,
                is_for_user: true,
                is_read: false,
                news: News::Mentioned,
            };
            let update = InboxUpdate {
                issues: Vec::new(),
                events: events
                    .iter()
                    .map(|entry| ("1".into(), event(entry)))
                    .collect(),
                answered: HashMap::new(),
                failed: BTreeSet::new(),
                checked: now,
                oldest: days_ago(30),
                oldest_unread: days_ago(90),
            };
            store.save_inbox(&update).unwrap();
        };
        // The first ones count as read.
        save(&[("read", 29), ("old read", 31)]);
        save(&[("unread", 89), ("old unread", 91)]);

        let sql = "SELECT id FROM events ORDER BY id";
        let left: Vec<String> = read_ids(&store.db, sql, []).unwrap();
        assert_eq!(left, ["read", "unread"]);
    }
}
