//! The saved issues, and how the user's changes show on them.

use std::collections::{BTreeSet, HashMap, HashSet};

use rusqlite::{Connection, OptionalExtension, Params, Row, params};

use super::{
    Changed, Store, StoreError, SyncState, json, queue, read_json, read_optional_time, read_time,
    sync_state,
};
use crate::{
    change::{Change, Edit, document},
    issue::{Comment, Fields, Issue, IssueDetails, Person, Search, Transition},
};

impl Store {
    /// All saved issues with the user's changes, most recently updated first.
    pub fn issues(&self) -> Result<Vec<Issue>, StoreError> {
        // Otherwise a change that is sent right now could be missing in both tables.
        let snapshot = self.db.unchecked_transaction()?;
        let Some(state) = sync_state(&snapshot)? else {
            return Ok(Vec::new());
        };
        read_issues(
            &snapshot,
            &state,
            "FROM issues ORDER BY updated_ms DESC, id",
            [],
        )
    }

    /// The saved issues that match the query, most recently updated first.
    pub fn search(&self, query: &str) -> Result<Vec<Issue>, StoreError> {
        let snapshot = self.db.unchecked_transaction()?;
        let Some(state) = sync_state(&snapshot)? else {
            return Ok(Vec::new());
        };
        let unsent = queue::unsent(&snapshot, &state.account)?;
        let summaries: HashMap<&str, &str> = unsent
            .iter()
            .filter_map(|change| match &change.edit {
                Edit::Summary(summary) => Some((change.issue_id.as_str(), summary.as_str())),
                _ => None,
            })
            .collect();
        // Reading the other columns of every issue would take most of the time.
        let mut keys = snapshot.prepare("SELECT id, key, summary FROM issues")?;
        let search = Search::new(query);
        let mut found: Vec<String> = Vec::new();
        let mut rows = keys.query([])?;
        while let Some(row) = rows.next()? {
            let (id, key, summary): (String, String, String) = row.try_into()?;
            let summary = summaries.get(id.as_str()).copied().unwrap_or(&summary);
            if search.finds(&key, summary) {
                found.push(id);
            }
        }
        read_issues(
            &snapshot,
            &state,
            "FROM issues WHERE issues.id IN (SELECT value FROM json_each(?1))
             ORDER BY updated_ms DESC, id",
            [json(&found)],
        )
    }

    /// Saves issues whose list is saved already. The other way round, the next cleanup would remove
    /// them. Without details, the ones saved earlier stay.
    pub fn save_issues(&mut self, issues: &[IssueDetails]) -> Result<Changed, StoreError> {
        let transaction = self.db.transaction()?;
        let mut changed = Changed {
            issues: save_all(&transaction, issues)?,
            ..Default::default()
        };
        changed.add_lists(&transaction)?;
        transaction.commit()?;
        Ok(changed)
    }

    pub fn id_of_key(&self, key: &str) -> Result<Option<String>, StoreError> {
        let id = self
            .db
            .query_row("SELECT id FROM issues WHERE key = ?1", [key], |row| {
                row.get(0)
            })
            .optional()?;
        Ok(id)
    }

    pub(crate) fn issue_ids(&self) -> Result<HashSet<String>, StoreError> {
        let mut query = self.db.prepare("SELECT id FROM issues")?;
        let ids = query
            .query_map([], |row| row.get(0))?
            .collect::<Result<_, _>>()?;
        Ok(ids)
    }

    /// One saved issue with everything its page shows. `None` when it is no longer saved.
    pub fn issue(&self, id: &str) -> Result<Option<IssueDetails>, StoreError> {
        let snapshot = self.db.unchecked_transaction()?;
        let (Some(state), Some(mut details)) =
            (sync_state(&snapshot)?, issue_in_jira(&snapshot, id)?)
        else {
            return Ok(None);
        };
        let status_in_jira = details.issue.status.clone();
        let unsent = queue::unsent(&snapshot, &state.account)?;
        show_changes(&mut details.issue, &unsent, &state.user);

        // Until the new status is sent, the user can always go back.
        if details.issue.status.id != status_in_jira.id
            && let Some(transitions) = &mut details.transitions
        {
            transitions.retain(|transition| transition.to.id != status_in_jira.id);
            transitions.push(Transition {
                id: String::new(),
                to: status_in_jira,
                needs_input: false,
                resolutions: Vec::new(),
            });
        }
        for change in unsent.iter().filter(|change| change.issue_id == id) {
            match &change.edit {
                Edit::Description(description) => details.description = description.clone(),
                Edit::Comment(text) => {
                    details.comment_count += 1;
                    details.comments.push(Comment {
                        id: format!("waiting-{}", change.id),
                        author: Some(state.user.name.clone()),
                        created: change.created,
                        body: document(text),
                        is_waiting: true,
                    });
                }
                // `show_changes` has applied the others.
                _ => {}
            }
        }
        Ok(Some(details))
    }

    /// The page of an issue in the browser.
    pub fn issue_url(&self, id: &str) -> Result<String, StoreError> {
        let url = self
            .db
            .query_row(
                "SELECT site || '/browse/' || key FROM sync, issues WHERE issues.id = ?1",
                [id],
                |row| row.get(0),
            )
            .optional()?;
        url.ok_or(StoreError::UnknownIssue)
    }

    /// Everyone who can be assigned to the issue: the user first, then by name.
    pub fn assignable_people(&self, issue_id: &str) -> Result<Vec<Person>, StoreError> {
        let Some(SyncState { user, .. }) = self.sync_state()? else {
            return Ok(Vec::new());
        };
        let people: Option<Vec<Person>> = self
            .db
            .query_row(
                &format!(
                    "SELECT people FROM people JOIN issues ON project = {PROJECT}
                     WHERE issues.id = ?1"
                ),
                [issue_id],
                |row| read_json(row, "people"),
            )
            .optional()?;
        let mut people = people.unwrap_or_default();
        people.retain(|person| person.id != user.id);
        people.sort_by_cached_key(|person| person.name.to_lowercase());
        people.insert(0, user);
        Ok(people)
    }

    /// The projects whose assignable people are not known yet.
    pub(crate) fn projects_without_people(&self) -> Result<Vec<String>, StoreError> {
        let mut query = self.db.prepare(&format!(
            "SELECT DISTINCT {PROJECT} FROM issues
             WHERE {PROJECT} NOT IN (SELECT project FROM people)"
        ))?;
        let projects = query
            .query_map([], |row| row.get(0))?
            .collect::<Result<_, _>>()?;
        Ok(projects)
    }

    pub(crate) fn save_people(&self, project: &str, people: &[Person]) -> Result<(), StoreError> {
        self.db.execute(
            "INSERT OR REPLACE INTO people (project, people) VALUES (?1, ?2)",
            [project, &json(&people)],
        )?;
        Ok(())
    }
}

/// The project key at the start of an issue key.
const PROJECT: &str = "substr(issues.key, 1, instr(issues.key, '-') - 1)";

/// Returns the IDs of the issues that are different now.
pub(super) fn save_all(
    db: &Connection,
    issues: &[IssueDetails],
) -> Result<BTreeSet<String>, StoreError> {
    let mut changed = BTreeSet::new();
    for details in issues {
        if save_issue(db, details)? {
            changed.insert(details.issue.id.clone());
        }
    }
    Ok(changed)
}

/// Returns whether the issue is different now. Parts of it that are not loaded keep their saved
/// value.
///
/// An answer that is older than the saved issue is ignored. Jira's search can lag behind, and an
/// answer can be on its way while a change of the user arrives.
pub(super) fn save_issue(db: &Connection, details: &IssueDetails) -> Result<bool, StoreError> {
    let issue = &details.issue;
    let mut newer = db.prepare_cached("SELECT 1 FROM issues WHERE id = ?1 AND updated_ms > ?2")?;
    if newer.exists(params![issue.id, issue.updated.as_millisecond()])? {
        return Ok(false);
    }
    let mut upsert = db.prepare_cached(
        "INSERT INTO issues (id, key, summary, status, priority, assignee, updated_ms, fields)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)
         ON CONFLICT DO UPDATE SET
            key = excluded.key,
            summary = excluded.summary,
            status = excluded.status,
            priority = excluded.priority,
            assignee = excluded.assignee,
            updated_ms = excluded.updated_ms,
            fields = excluded.fields
         WHERE (key, summary, status, priority, assignee, updated_ms, fields)
            IS NOT (excluded.key, excluded.summary, excluded.status, excluded.priority,
                excluded.assignee, excluded.updated_ms, excluded.fields)",
    )?;
    let mut rows = upsert.execute(params![
        issue.id,
        issue.key,
        issue.summary,
        json(&issue.status),
        issue.priority.as_ref().map(json),
        issue.assignee.as_ref().map(json),
        issue.updated.as_millisecond(),
        issue.is_complete.then(|| json(&issue.fields)),
    ])?;
    if let Some(transitions) = &details.transitions {
        let mut upsert = db.prepare_cached(
            "INSERT INTO issue_details (issue_id, transitions) VALUES (?1, ?2)
             ON CONFLICT DO UPDATE SET transitions = excluded.transitions
             WHERE transitions IS NOT excluded.transitions",
        )?;
        rows += upsert.execute([&issue.id, &json(transitions)])?;
    }
    if let Some(details_from) = details.details_from {
        let mut upsert = db.prepare_cached(
            "INSERT INTO issue_details
                (issue_id, details_ms, description, comments, comment_count)
             VALUES (?1, ?2, ?3, ?4, ?5)
             ON CONFLICT DO UPDATE SET
                details_ms = excluded.details_ms,
                description = excluded.description,
                comments = excluded.comments,
                comment_count = excluded.comment_count
             WHERE (details_ms, description, comments, comment_count)
                IS NOT (excluded.details_ms, excluded.description, excluded.comments,
                    excluded.comment_count)",
        )?;
        rows += upsert.execute(params![
            issue.id,
            details_from.as_millisecond(),
            details.description,
            json(&details.comments),
            details.comment_count,
        ])?;
    }
    Ok(rows > 0)
}

/// The issue without the changes that Jira does not have yet.
pub(super) fn issue_in_jira(db: &Connection, id: &str) -> Result<Option<IssueDetails>, StoreError> {
    let details = db
        .query_row(
            &format!(
                "SELECT {LIST_COLUMNS}, {IN_SPRINT}, transitions, details_ms, description,
 coalesce(comments, '[]') AS comments, coalesce(comment_count, 0) AS comment_count
 FROM issues LEFT JOIN issue_details ON issue_id = issues.id WHERE issues.id = ?1"
            ),
            [id],
            |row| {
                Ok(IssueDetails {
                    issue: read_issue(row)?,
                    details_from: read_optional_time(row, "details_ms")?,
                    description: row.get("description")?,
                    transitions: read_json(row, "transitions")?,
                    comments: read_json(row, "comments")?,
                    comment_count: row.get("comment_count")?,
                })
            },
        )
        .optional()?;
    Ok(details)
}

/// Every column that `read_issue` needs, except for `IN_SPRINT`.
const LIST_COLUMNS: &str =
    "issues.id, key, summary, status, priority, assignee, updated_ms, fields";
const IN_SPRINT: &str = r#"issues.id IN (
        SELECT issue_id FROM list_issues JOIN lists ON lists.id = list_id
        WHERE name = '{"kind":"sprint"}'
    ) AS in_sprint"#;

/// Reads issues with the user's changes. `rest` is the query from `FROM` on.
pub(super) fn read_issues(
    db: &Connection,
    state: &SyncState,
    rest: &str,
    params: impl Params,
) -> Result<Vec<Issue>, StoreError> {
    let unsent = queue::unsent(db, &state.account)?;
    let mut query = db.prepare(&format!("SELECT {LIST_COLUMNS}, {IN_SPRINT} {rest}"))?;
    let issues = query
        .query_map(params, |row| {
            let mut issue = read_issue(row)?;
            show_changes(&mut issue, &unsent, &state.user);
            Ok(issue)
        })?
        .collect::<Result<_, _>>()?;
    Ok(issues)
}

/// `show_changes` fills in `is_mine`, because it depends on unsent changes too.
fn read_issue(row: &Row) -> rusqlite::Result<Issue> {
    let fields: Option<Fields> = read_json(row, "fields")?;
    Ok(Issue {
        id: row.get("id")?,
        key: row.get("key")?,
        summary: row.get("summary")?,
        status: read_json(row, "status")?,
        priority: read_json(row, "priority")?,
        assignee: read_json(row, "assignee")?,
        updated: read_time(row, "updated_ms")?,
        is_mine: false,
        in_sprint: row.get("in_sprint")?,
        is_complete: fields.is_some(),
        fields: fields.unwrap_or_default(),
    })
}

fn show_changes(issue: &mut Issue, unsent: &[Change], user: &Person) {
    for change in unsent {
        if change.issue_id == issue.id {
            change.edit.apply_to(issue);
        }
    }
    issue.is_mine = issue.assignee.as_ref().is_some_and(|a| a.id == user.id);
}
