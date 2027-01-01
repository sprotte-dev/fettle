//! The saved issues, and how the user's changes show on them.

use std::{
    borrow::Cow,
    collections::{BTreeSet, HashMap, HashSet},
    slice,
};

use jiff::Timestamp;
use rusqlite::{Connection, OptionalExtension, Params, Row, params};

use super::{
    Changed, Store, StoreError, SyncState,
    fields::{
        Impediment, flag_form_of, impediments, issues_with_flag_form, share_form,
        share_status_options, shared_form, shared_tabs,
    },
    json,
    list_fields::{fields_to_load, flags, has_watching, path_of},
    lists::{account, keep},
    pictures::save_pictures,
    queue, read_ids, read_json, read_optional_time, read_time, sync_state,
};
use crate::{
    change::{Audience, Change, Edit, contains},
    fields::{FieldValue, Options},
    issue::{
        Attachment, Comment, Content, Fields, Issue, IssueDetails, LinkedIssue, OwnComments,
        Person, Search, Transition, WebLink,
    },
    list::ListId,
};

/// Missing in the fields of issues that were saved by version 0.7.0 or older, which makes the next
/// sync load them once more. `null` when Jira did not say anything about it.
const WATCHING: &str = "$.watching";

impl Store {
    /// All saved issues with the user's changes, most recently updated first.
    pub fn issues(&self) -> Result<Vec<Issue>, StoreError> {
        // Otherwise a change that is sent right now could be missing in both tables.
        let snapshot = self.db.unchecked_transaction()?;
        let Some(state) = sync_state(&snapshot)? else {
            return Ok(Vec::new());
        };
        let unsent = queue::unsent(&snapshot, &state.account)?;
        read_issues(
            &snapshot,
            &unsent,
            &state.user,
            "FROM issues ORDER BY updated_ms DESC, id",
            [],
        )
    }

    /// The issue without its details, which is much less to read.
    pub fn issue_row(&self, id: &str) -> Result<Option<Issue>, StoreError> {
        let snapshot = self.db.unchecked_transaction()?;
        let Some(state) = sync_state(&snapshot)? else {
            return Ok(None);
        };
        let unsent = queue::unsent(&snapshot, &state.account)?;
        let rest = "FROM issues WHERE issues.id = ?1";
        Ok(read_issues(&snapshot, &unsent, &state.user, rest, [id])?.pop())
    }

    /// The saved issues that match the query, most recently updated first.
    pub fn search(&self, query: &str) -> Result<Vec<Issue>, StoreError> {
        self.search_in("issues", [], query, usize::MAX)
    }

    /// The saved issues that can be the parent of this one, as far as Fettle knows: those of the
    /// same project, without subtasks and its own children.
    pub fn possible_parents(&self, id: &str, query: &str) -> Result<Vec<Issue>, StoreError> {
        // A pending removal has a row with a NULL parent and must override Jira too.
        let same_project = format!(
            "issues LEFT JOIN (
                SELECT issue_id, edit ->> '$.value.id' AS parent_id FROM changes
                WHERE id IN (
                    SELECT max(changes.id) FROM changes JOIN sync USING (account)
                    WHERE rejection IS NULL AND edit ->> 'field' = 'parent' GROUP BY issue_id
                )
             ) ON issue_id = issues.id
             WHERE {PROJECT} = (SELECT {PROJECT} FROM issues WHERE id = ?1) AND id <> ?1
             AND fields ->> '$.kind.isSubtask' IS NOT TRUE
             AND iif(issue_id IS NULL, fields ->> '$.parent.id', parent_id) IS NOT ?1
             ORDER BY updated_ms DESC, id"
        );
        self.search_in(&same_project, [id], query, MOST_PARENTS)
    }

    /// `source` is a table, which can have a condition and an order.
    pub(super) fn search_in(
        &self,
        source: &str,
        params: impl Params,
        query: &str,
        most: usize,
    ) -> Result<Vec<Issue>, StoreError> {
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
        let mut keys = snapshot.prepare(&format!("SELECT id, key, summary FROM {source}"))?;
        let search = Search::new(query);
        let mut found: Vec<String> = Vec::new();
        let mut rows = keys.query(params)?;
        while let Some(row) = rows.next()? {
            let (id, key, summary): (String, String, String) = row.try_into()?;
            let summary = summaries.get(id.as_str()).copied().unwrap_or(&summary);
            if search.finds(&key, summary) {
                found.push(id);
            }
            if found.len() == most {
                break;
            }
        }
        read_issues(
            &snapshot,
            &unsent,
            &state.user,
            "FROM issues WHERE issues.id IN (SELECT value FROM json_each(?1))
             ORDER BY updated_ms DESC, id",
            [json(&found)],
        )
    }

    /// Saves issues whose list is saved already. The other way round, the next cleanup would remove
    /// them. Without details, the ones saved earlier stay.
    pub fn save_issues(&mut self, issues: &[IssueDetails]) -> Result<Changed, StoreError> {
        let transaction = self.write()?;
        let changed = save_and_name(&transaction, issues)?;
        transaction.commit()?;
        Ok(changed)
    }

    /// Saves an issue that was loaded with this account, unless the user has switched to another.
    pub(crate) fn save_loaded(
        &mut self,
        account: &str,
        issue: &IssueDetails,
        opened: bool,
    ) -> Result<Changed, StoreError> {
        let transaction = self.write()?;
        expect_account(&transaction, account)?;
        let mut changed = if opened {
            keep(&transaction, &issue.issue.id)?
        } else {
            Changed::default()
        };
        changed.extend(save_and_name(&transaction, slice::from_ref(issue))?);
        transaction.commit()?;
        Ok(changed)
    }

    /// Shows issues from a search in Jira like saved ones, with the user's changes.
    pub fn show_found(&mut self, found: Vec<Issue>) -> Result<Vec<Issue>, StoreError> {
        self.show_found_for(&account(&self.db)?, found)
    }

    /// Like `show_found`, for a search that may have finished after an account switch.
    pub fn show_found_for(
        &mut self,
        account: &str,
        mut found: Vec<Issue>,
    ) -> Result<Vec<Issue>, StoreError> {
        self.save_pictures(account, found.iter().flat_map(Issue::people))?;
        let snapshot = self.db.unchecked_transaction()?;
        let state = sync_state(&snapshot)?
            .filter(|state| state.account == account)
            .ok_or(StoreError::NoAccount)?;
        let unsent = queue::unsent(&snapshot, account)?;
        let site = Site::read(&snapshot)?;
        for issue in &mut found {
            show_changes(issue, &unsent, &state.user, &site);
        }
        Ok(found)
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

    /// Those of the issues for which a list has everything to show, including these fields.
    pub(crate) fn complete_ids(
        &self,
        ids: &[String],
        fields: &[String],
        with_transitions: bool,
    ) -> Result<HashSet<String>, StoreError> {
        let mut paths: Vec<String> = fields.iter().map(|id| path_of(id)).collect();
        paths.push(WATCHING.to_owned());
        read_ids(
            &self.db,
            "SELECT id FROM issues
             WHERE id IN (SELECT value FROM json_each(?3)) AND NOT EXISTS (
                SELECT 1 FROM json_each(?1) AS path WHERE json_type(fields, path.value) IS NULL
             ) AND (NOT ?2 OR id IN (
                SELECT issue_id FROM issue_details WHERE transitions IS NOT NULL
             ))",
            params![json(&paths), with_transitions, json(&ids)],
        )
    }

    /// Only issues in the previous sync were checked for updates during the whole interval. Older
    /// versions of Fettle have not saved the fields.
    pub(crate) fn ids_with_current_details(&self) -> Result<HashSet<String>, StoreError> {
        read_ids(
            &self.db,
            r#"SELECT id FROM issues JOIN issue_details ON issue_id = id
             WHERE details_ms >= updated_ms AND instr(content, '"fields":[') > 0
               AND json_type(fields, ?3) IS NOT NULL
               AND id IN (SELECT issue_id FROM list_issues JOIN lists ON lists.id = list_id
                          WHERE name IN (?1, ?2))"#,
            [
                json(&ListId::Mine),
                json(&ListId::Sprint),
                WATCHING.to_owned(),
            ],
        )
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
        let site = Site::read(&snapshot)?;
        show_changes(&mut details.issue, &unsent, &state.user, &site);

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
                fields: Vec::new(),
                optional: Some(Vec::new()),
                options: Options::new(),
                has_unknown_form: false,
            });
        }
        for change in unsent.iter().filter(|change| change.issue_id == id) {
            match &change.edit {
                Edit::Comment(comment) => {
                    let has_customers = details.issue.fields.has_customers;
                    details.comment_count += 1;
                    details.comments.push(Comment {
                        id: format!("waiting-{}", change.id),
                        parent_id: comment.parent_id.clone(),
                        author: Some(state.user.clone()),
                        created: change.created,
                        updated: None,
                        body: comment.body.clone(),
                        is_waiting: true,
                        is_internal: match comment.audience {
                            Some(audience) => audience == Audience::Team,
                            None => has_customers == Some(true),
                        },
                    });
                }
                Edit::CommentText(text) => {
                    details.change_comment(text, change.created);
                    details.own_comments.edits.push(text.clone());
                }
                // `show_changes` has only applied what lists show as well.
                edit => edit.apply_to_details(&mut details),
            }
        }
        details.own_comments.user_id = state.user.id.clone();
        if let Some(content) = &mut details.content {
            details.own_comments.rights = content.rights.unwrap_or_default();
            show_saved(&snapshot, &unsent, &state.user, content)?;
            if content.form.is_none() {
                content.form = shared_form(&snapshot, &details.issue)?;
            }
        }
        details.tabs = shared_tabs(&snapshot, &details.issue)?;
        details.ask_only_for_missing();
        Ok(Some(details))
    }

    /// The account that is saved, and the files of one of its issues.
    pub fn attachments(&self, issue_id: &str) -> Result<(String, Vec<Attachment>), StoreError> {
        let snapshot = self.db.unchecked_transaction()?;
        let state = sync_state(&snapshot)?.ok_or(StoreError::NoAccount)?;
        let content = content(&snapshot, issue_id)?.unwrap_or_default();
        Ok((state.account, content.attachments))
    }

    /// Remembers how texts refer to attachments, by the ID of the attachment.
    pub fn save_media_ids(
        &mut self,
        account: &str,
        issue_id: &str,
        media_ids: &HashMap<String, String>,
    ) -> Result<Changed, StoreError> {
        self.change_content(account, issue_id, |content| {
            let Some(content) = content else { return };
            for attachment in &mut content.attachments {
                if let Some(media_id) = media_ids.get(&attachment.id) {
                    attachment.media_id = Some(media_id.clone());
                }
            }
        })
    }

    /// Saves the links to other websites. Without details, the issue has no page that shows them.
    pub fn save_web_links(
        &mut self,
        account: &str,
        issue_id: &str,
        links: Vec<WebLink>,
    ) -> Result<Changed, StoreError> {
        self.change_content(account, issue_id, |content| {
            if let Some(content) = content {
                content.web_links = Some(links);
            }
        })
    }

    /// Forgets an attachment that Jira does not have any more.
    pub fn remove_attachment(
        &mut self,
        account: &str,
        issue_id: &str,
        id: &str,
    ) -> Result<Changed, StoreError> {
        self.change_content(account, issue_id, |content| {
            if let Some(content) = content {
                content.attachments.retain(|attachment| attachment.id != id);
            }
        })
    }

    pub(crate) fn change_content(
        &mut self,
        account: &str,
        issue_id: &str,
        change: impl FnOnce(&mut Option<Content>),
    ) -> Result<Changed, StoreError> {
        let transaction = self.write()?;
        expect_account(&transaction, account)?;
        let before = content(&transaction, issue_id)?;
        let mut content = before.clone();
        change(&mut content);
        let Some(content) = content.filter(|content| before.as_ref() != Some(content)) else {
            return Ok(Changed::default());
        };
        let rows = transaction.execute(
            "INSERT INTO issue_details (issue_id, content) SELECT id, ?2 FROM issues WHERE id = ?1
             ON CONFLICT DO UPDATE SET content = excluded.content",
            [issue_id, &json(&content)],
        )?;
        if rows == 0 {
            return Err(StoreError::UnknownIssue);
        }
        let changed = Changed::issue(&transaction, issue_id)?;
        transaction.commit()?;
        Ok(changed)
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
        Ok(user_first(user, people.unwrap_or_default()))
    }

    /// Like `assignable_people`, for a new issue. `None` until they were loaded once.
    pub fn people_in_project(&self, project_key: &str) -> Result<Option<Vec<Person>>, StoreError> {
        let snapshot = self.db.unchecked_transaction()?;
        let Some(SyncState { user, .. }) = sync_state(&snapshot)? else {
            return Ok(None);
        };
        let people: Option<Vec<Person>> = snapshot
            .query_row(
                "SELECT people FROM people WHERE project = ?1",
                [project_key],
                |row| read_json(row, "people"),
            )
            .optional()?;
        Ok(people.map(|people| user_first(user, people)))
    }

    /// The projects whose assignable people are not known yet.
    pub(crate) fn projects_without_people(&self, account: &str) -> Result<Vec<String>, StoreError> {
        read_ids(
            &self.db,
            &format!(
                "SELECT DISTINCT {PROJECT} FROM issues
                 WHERE {PROJECT} NOT IN (SELECT project FROM people)
                   AND EXISTS (SELECT 1 FROM sync WHERE account = ?1)"
            ),
            [account],
        )
    }

    pub fn save_people(&mut self, project: &str, people: &[Person]) -> Result<(), StoreError> {
        let transaction = self.write()?;
        save_people(&transaction, project, people)?;
        transaction.commit()?;
        Ok(())
    }

    /// Saves a Jira response only for the login that requested it, with that user first in the picker.
    pub fn save_people_for(
        &mut self,
        account: &str,
        project: &str,
        people: Vec<Person>,
    ) -> Result<Vec<Person>, StoreError> {
        let transaction = self.write()?;
        let state = sync_state(&transaction)?
            .filter(|state| state.account == account)
            .ok_or(StoreError::NoAccount)?;
        save_people(&transaction, project, &people)?;
        transaction.commit()?;
        Ok(user_first(state.user, people))
    }
}

fn save_people(db: &Connection, project: &str, people: &[Person]) -> Result<(), StoreError> {
    save_pictures(db, people)?;
    db.execute(
        "INSERT OR REPLACE INTO people (project, people) VALUES (?1, ?2)",
        [project, &json(&people)],
    )?;
    Ok(())
}

fn user_first(user: Person, mut people: Vec<Person>) -> Vec<Person> {
    people.retain(|person| person.id != user.id);
    people.sort_by_cached_key(|person| person.name.to_lowercase());
    people.insert(0, user);
    people
}

/// Nobody looks through more, typing another word is faster.
pub(super) const MOST_PARENTS: usize = 100;

/// The project key at the start of an issue key.
const PROJECT: &str = "substr(issues.key, 1, instr(issues.key, '-') - 1)";

pub(super) fn expect_account(db: &Connection, account: &str) -> Result<(), StoreError> {
    match sync_state(db)? {
        Some(state) if state.account == account => Ok(()),
        _ => Err(StoreError::NoAccount),
    }
}

/// Saves the issues and names the lists that show them.
fn save_and_name(db: &Connection, issues: &[IssueDetails]) -> Result<Changed, StoreError> {
    let mut changed = Changed {
        issues: save_all(db, issues)?,
        ..Default::default()
    };
    changed.add_lists(db)?;
    Ok(changed)
}

/// Returns the IDs of the issues that are different now.
pub(super) fn save_all(
    db: &Connection,
    issues: &[IssueDetails],
) -> Result<BTreeSet<String>, StoreError> {
    let flags = if issues.iter().any(|details| details.form().is_some()) {
        flags(db)?
    } else {
        Vec::new()
    };
    let before = impediments(db, &flags)?;
    let mut changed = BTreeSet::new();
    for details in issues {
        if save_issue(db, details)? {
            changed.insert(details.issue.id.clone());
        }
    }
    // A form is also about all other issues of the same project and type.
    let after = impediments(db, &flags)?;
    let forms = issues
        .iter()
        .filter_map(|details| flag_form_of(&details.issue));
    let forms: BTreeSet<_> = forms
        .filter(|form| before.get(form) != after.get(form))
        .collect();
    if !forms.is_empty() {
        changed.extend(issues_with_flag_form(db, &forms)?);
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
    let authors = details.comments.iter().flat_map(|comment| &comment.author);
    let filled = details.content.iter().flat_map(|content| &content.fields);
    let in_fields = filled.flatten().flat_map(|field| field.value.people());
    save_pictures(db, issue.people().chain(authors).chain(in_fields))?;
    let transitions = match &details.transitions {
        Some(transitions) => Some(add_known_forms(db, &issue.id, transitions)?),
        // Another status allows other changes.
        None => {
            db.prepare_cached(
                "UPDATE issue_details SET transitions = NULL WHERE issue_id = ?1
                 AND ?2 IS NOT (SELECT status ->> 'id' FROM issues WHERE id = ?1)",
            )?
            .execute([&issue.id, &issue.status.id])?;
            None
        }
    };
    let mut fields = add_chosen_fields(db, details)?;
    let is_locked = is_locked(db, details)?;
    if fields.is_locked != is_locked {
        fields.to_mut().is_locked = is_locked;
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
        issue.is_complete.then(|| json(&*fields)),
    ])?;
    if let Some(transitions) = transitions {
        let mut upsert = db.prepare_cached(
            "INSERT INTO issue_details (issue_id, transitions) VALUES (?1, ?2)
             ON CONFLICT DO UPDATE SET transitions = excluded.transitions
             WHERE transitions IS NOT excluded.transitions",
        )?;
        rows += upsert.execute([&issue.id, &json(&transitions)])?;
    }
    share_form(db, details)?;
    share_status_options(db, details)?;
    if let Some(details_from) = details.details_from {
        let content = match &details.content {
            Some(content) => Some(add_known_content(db, &issue.id, details_from, content)?),
            None => None,
        };
        let mut upsert = db.prepare_cached(
            "INSERT INTO issue_details
                (issue_id, details_ms, description, comments, comment_count, content)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6)
             ON CONFLICT DO UPDATE SET
                details_ms = excluded.details_ms,
                description = excluded.description,
                comments = excluded.comments,
                comment_count = excluded.comment_count,
                content = excluded.content
             WHERE (details_ms, description, comments, comment_count, content)
                IS NOT (excluded.details_ms, excluded.description, excluded.comments,
                    excluded.comment_count, excluded.content)",
        )?;
        rows += upsert.execute(params![
            issue.id,
            details_from.as_millisecond(),
            details.description,
            json(&add_known_parents(db, &issue.id, &details.comments)?),
            details.comment_count,
            content.as_ref().map(json),
        ])?;
    }
    Ok(rows > 0)
}

/// What the form of the issue says, or what is known about this version of it. Answers for lists do
/// not have the form.
fn is_locked(db: &Connection, details: &IssueDetails) -> Result<bool, StoreError> {
    let issue = &details.issue;
    if let Some(form) = details.form().filter(|_| details.is_current()) {
        return Ok(!form.can_edit);
    }
    let mut known = db.prepare_cached(
        "SELECT 1 FROM issues WHERE id = ?1 AND updated_ms = ?2 AND fields ->> '$.isLocked'",
    )?;
    Ok(
        issue.fields.is_locked
            || known.exists(params![issue.id, issue.updated.as_millisecond()])?,
    )
}

/// An answer with all fields also has those that the user has chosen for lists. In all others, they
/// are already where they belong.
fn add_chosen_fields<'a>(
    db: &Connection,
    details: &'a IssueDetails,
) -> Result<Cow<'a, Fields>, StoreError> {
    let issue = &details.issue;
    let has_all = details.content.as_ref().is_some_and(|content| content.fields.is_some())
        // The page of an issue can be older than its row.
        && details.is_current();
    if !has_all {
        return Ok(Cow::Borrowed(&issue.fields));
    }
    let values = fields_to_load(db)?.into_iter().map(|id| {
        let value = details.other_value(&id).cloned();
        (id, value)
    });
    Ok(Cow::Owned(Fields {
        others: values.collect(),
        ..issue.fields.clone()
    }))
}

/// What a status change asks for is only known from requests for single issues. The answer for a
/// list must not throw it away.
fn add_known_forms<'a>(
    db: &Connection,
    issue_id: &str,
    transitions: &'a [Transition],
) -> Result<Cow<'a, [Transition]>, StoreError> {
    if !transitions.iter().any(|way| way.has_unknown_form) {
        return Ok(transitions.into());
    }
    let mut transitions = transitions.to_vec();
    let known: Option<Option<Vec<Transition>>> = db
        .prepare_cached("SELECT transitions FROM issue_details WHERE issue_id = ?1")?
        .query_row([issue_id], |row| read_json(row, "transitions"))
        .optional()?;
    let known = known.flatten().unwrap_or_default();
    for transition in transitions.iter_mut().filter(|way| way.has_unknown_form) {
        // An older version has not saved the optional fields, so its forms are loaded again.
        let same = |known: &&Transition| {
            known.id == transition.id && !known.has_unknown_form && known.optional.is_some()
        };
        if let Some(known) = known.iter().find(same) {
            *transition = Transition {
                to: transition.to.clone(),
                ..known.clone()
            };
        }
    }
    Ok(transitions.into())
}

/// Jira does not always say what a comment replies to, and that never changes.
fn add_known_parents(
    db: &Connection,
    issue_id: &str,
    comments: &[Comment],
) -> Result<Vec<Comment>, StoreError> {
    let known: Option<Vec<Comment>> = db
        .prepare_cached("SELECT comments FROM issue_details WHERE issue_id = ?1")?
        .query_row([issue_id], |row| read_json(row, "comments"))
        .optional()?;
    let known = known.unwrap_or_default();
    let mut comments = comments.to_vec();
    for comment in comments.iter_mut().filter(|new| new.parent_id.is_none()) {
        let same = known.iter().find(|known| known.id == comment.id);
        comment.parent_id = same.and_then(|known| known.parent_id.clone());
    }
    Ok(comments)
}

fn content(db: &Connection, issue_id: &str) -> Result<Option<Content>, StoreError> {
    let content: Option<Option<Content>> = db
        .prepare_cached("SELECT content FROM issue_details WHERE issue_id = ?1")?
        .query_row([issue_id], |row| read_json(row, "content"))
        .optional()?;
    Ok(content.flatten())
}

/// Jira does not send how texts refer to attachments, and finding out again takes a request for
/// each of them. What the user can change is only known from requests for single issues, and the
/// links to other websites have a request of their own.
fn add_known_content(
    db: &Connection,
    issue_id: &str,
    details_from: Timestamp,
    new: &Content,
) -> Result<Content, StoreError> {
    let mut new = new.clone();
    let known = content(db, issue_id)?.unwrap_or_default();
    let mut media_ids: HashMap<String, String> = known
        .attachments
        .into_iter()
        .filter_map(|known| Some((known.id, known.media_id?)))
        .collect();
    for attachment in &mut new.attachments {
        attachment.media_id = attachment
            .media_id
            .take()
            .or_else(|| media_ids.remove(&attachment.id));
    }
    // Jira still has the last word when the user makes use of them.
    new.rights = new.rights.or(known.rights);
    new.deletable = new.deletable.or(known.deletable);
    new.web_links = new.web_links.or(known.web_links);
    // A change can have moved the issue to another project or type, or finished it.
    if new.form.is_none() {
        let mut same_version = db.prepare_cached(
            "SELECT 1 FROM issue_details WHERE issue_id = ?1 AND details_ms = ?2",
        )?;
        if same_version.exists(params![issue_id, details_from.as_millisecond()])? {
            new.form = known.form;
        }
    }
    Ok(new)
}

/// Shows other issues as they are in the lists. They can change without this issue changing.
fn show_saved(
    db: &Connection,
    unsent: &[Change],
    user: &Person,
    content: &mut Content,
) -> Result<(), StoreError> {
    let links = content.links.iter_mut().map(|link| &mut link.issue);
    let others: Vec<&mut LinkedIssue> = links.chain(&mut content.subtasks).collect();
    if others.is_empty() {
        return Ok(());
    }
    let ids: Vec<&str> = others.iter().map(|other| other.id.as_str()).collect();
    let saved = read_issues(
        db,
        unsent,
        user,
        "FROM issues WHERE issues.id IN (SELECT value FROM json_each(?1))",
        [json(&ids)],
    )?;
    let saved: HashMap<String, Issue> = saved
        .into_iter()
        .map(|issue| (issue.id.clone(), issue))
        .collect();
    for other in others {
        // An issue can be linked in more than one way.
        if let Some(issue) = saved.get(&other.id) {
            other.key.clone_from(&issue.key);
            other.summary.clone_from(&issue.summary);
            other.status.clone_from(&issue.status);
        }
    }
    Ok(())
}

/// The issue without the changes that Jira does not have yet.
pub(super) fn issue_in_jira(db: &Connection, id: &str) -> Result<Option<IssueDetails>, StoreError> {
    let mut details = db
        .query_row(
            &format!(
                "SELECT {LIST_COLUMNS}, {IN_SPRINT}, transitions, details_ms, description,
 coalesce(comments, '[]') AS comments, coalesce(comment_count, 0) AS comment_count, content
 FROM issues LEFT JOIN issue_details ON issue_id = issues.id WHERE issues.id = ?1"
            ),
            [id],
            |row| {
                Ok(IssueDetails {
                    issue: read_issue(row)?,
                    details_from: read_optional_time(row, "details_ms")?,
                    description: row.get("description")?,
                    transitions: read_json(row, "transitions")?,
                    resolution: None,
                    comments: read_json(row, "comments")?,
                    comment_count: row.get("comment_count")?,
                    content: read_json(row, "content")?,
                    tabs: None,
                    own_comments: OwnComments::default(),
                })
            },
        )
        .optional()?;
    if let Some(details) = &mut details {
        // Version 0.7.0 and older have only saved the form.
        details.issue.fields.is_locked |=
            details.is_current() && details.form().is_some_and(|form| !form.can_edit);
    }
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
    unsent: &[Change],
    user: &Person,
    rest: &str,
    params: impl Params,
) -> Result<Vec<Issue>, StoreError> {
    let site = Site::read(db)?;
    let mut query = db.prepare(&format!("SELECT {LIST_COLUMNS}, {IN_SPRINT} {rest}"))?;
    let issues = query
        .query_map(params, |row| {
            let mut issue = read_issue(row)?;
            show_changes(&mut issue, unsent, user, &site);
            Ok(issue)
        })?
        .collect::<Result<_, _>>()?;
    Ok(issues)
}

/// `show_changes` fills in `is_mine`, `is_flagged` and `impediment`, because they depend on unsent
/// changes too.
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
        is_flagged: false,
        impediment: None,
        is_complete: fields.is_some(),
        fields: fields.unwrap_or_default(),
    })
}

/// What the site says about all of its issues.
struct Site {
    flags: Vec<String>,
    impediments: HashMap<String, Impediment>,
    has_watching: bool,
}

impl Site {
    fn read(db: &Connection) -> Result<Self, StoreError> {
        let flags = flags(db)?;
        Ok(Self {
            impediments: impediments(db, &flags)?,
            flags,
            has_watching: has_watching(db)?,
        })
    }

    fn impediment_of(&self, issue: &Issue) -> Option<bool> {
        if self.impediments.is_empty() {
            return None;
        }
        let Impediment { field, option } = self.impediments.get(&flag_form_of(issue)?)?;
        // Missing while the field is not loaded.
        let value = issue.fields.others.get(&field.id)?;
        Some(matches!(value, Some(FieldValue::Choices(chosen)) if contains(chosen, option)))
    }
}

fn show_changes(issue: &mut Issue, unsent: &[Change], user: &Person, site: &Site) {
    for change in unsent {
        if change.issue_id == issue.id {
            change.edit.apply_to(issue);
        }
    }
    issue.is_mine = issue.assignee.as_ref().is_some_and(|a| a.id == user.id);
    let others = &issue.fields.others;
    issue.is_flagged = site
        .flags
        .iter()
        .any(|id| matches!(others.get(id), Some(Some(_))));
    issue.impediment = site.impediment_of(issue);
    if !site.has_watching {
        issue.fields.watching = None;
    }
}
