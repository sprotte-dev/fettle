//! What the user can enter into the fields of an issue. It depends on the project and the type, so
//! issues share it. That way, it also works for issues that were never opened, and offline.

use std::collections::{BTreeMap, HashSet};

use rusqlite::{Connection, OptionalExtension, params};
use serde::Serialize;

use super::{
    Changed, Store, StoreError, choice, create, issues::issue_in_jira, json, read_ids, read_json,
    save_choices,
};
use crate::{
    fields::{FieldOption, FieldTab, FieldValue, Form, Options},
    issue::{Issue, IssueDetails},
    list::ListId,
};

#[derive(Serialize)]
struct SavedForm<'a> {
    form: &'a Form,
    options: &'a Options,
}

impl Store {
    /// What the user can choose for a field, as Fettle remembers it. `None` until it was loaded
    /// once. For people, only those who are in the field in Jira: nobody else has to know them, and
    /// without a connection they would be lost after a change.
    pub fn field_options(
        &self,
        issue_id: &str,
        field_id: &str,
    ) -> Result<Option<Vec<FieldOption>>, StoreError> {
        let snapshot = self.db.unchecked_transaction()?;
        let issue = issue_in_jira(&snapshot, issue_id)?.ok_or(StoreError::UnknownIssue)?;
        let (Some(form), Some(project)) = (form_of(&issue.issue), &issue.issue.fields.project)
        else {
            return Ok(None);
        };
        let known = options(&snapshot, &form, &project.id, field_id)?;
        let known = match (known, status_options_for(&issue.issue, field_id)) {
            (None, Some(what)) => choice(&snapshot, &what)?,
            (known, _) => known,
        };
        Ok(known.or_else(|| match issue.value_of(field_id)? {
            people @ FieldValue::People(_) => Some(
                people
                    .entries()
                    .into_iter()
                    .map(FieldOption::from)
                    .collect(),
            ),
            _ => None,
        }))
    }

    /// Like `field_options`, for a new issue.
    pub fn options_for_new(
        &self,
        project_id: &str,
        type_id: &str,
        field_id: &str,
    ) -> Result<Option<Vec<FieldOption>>, StoreError> {
        let snapshot = self.db.unchecked_transaction()?;
        let form = create::form_of(project_id, type_id);
        options(&snapshot, &form, project_id, field_id)
    }

    /// Remembers what a search without words has found, unless the user has switched to another
    /// account.
    pub fn save_field_options(
        &mut self,
        account: &str,
        project_id: &str,
        field_id: &str,
        options: &[FieldOption],
    ) -> Result<(), StoreError> {
        self.save_choice(account, &found_for(project_id, field_id), &options)
    }

    /// Remembers the tabs of this issue for all others like it, unless the user has switched to
    /// another account.
    pub fn save_tabs(
        &mut self,
        account: &str,
        issue: &Issue,
        tabs: &[FieldTab],
    ) -> Result<Changed, StoreError> {
        let mut changed = Changed::default();
        let Some(what) = tabs_of(issue) else {
            return Ok(changed);
        };
        if shared_tabs(&self.db, issue)?.as_deref() != Some(tabs) {
            self.save_choice(account, &what, &tabs)?;
            changed.issues.insert(issue.id.clone());
        }
        Ok(changed)
    }

    /// One issue of the user or the current sprint for every project and type whose form is not
    /// known yet. The `asked` ones did not help, because nobody can change them. Three of them are
    /// enough to give up, and one that is done is the least likely to help.
    pub(crate) fn issues_with_unknown_fields(
        &self,
        asked: &HashSet<String>,
    ) -> Result<Vec<String>, StoreError> {
        read_ids(
            &self.db,
            "WITH asked AS (SELECT value FROM json_each(?3))
             SELECT id, min(2 * (id IN asked) + (status ->> '$.category' = 'done')) AS rank
             FROM issues
             WHERE fields ->> '$.project.id' IS NOT NULL AND fields ->> '$.kind.id' IS NOT NULL
               AND id IN (SELECT issue_id FROM list_issues JOIN lists ON lists.id = list_id
                          WHERE name IN (?1, ?2))
             GROUP BY fields ->> '$.project.id', fields ->> '$.kind.id'
             HAVING rank < 2 AND sum(id IN asked) < 3 AND NOT EXISTS (SELECT 1 FROM choices WHERE what = printf(
                'edit form %s %s', fields ->> '$.project.id', fields ->> '$.kind.id'))",
            params![json(&ListId::Mine), json(&ListId::Sprint), json(asked)],
        )
    }
}

/// Saves the form of this issue for all others like it. One that cannot be changed, for example
/// because it is closed, says nothing about them.
pub(super) fn share_form(db: &Connection, details: &IssueDetails) -> Result<(), StoreError> {
    let form = details
        .content
        .as_ref()
        .and_then(|content| content.form.as_ref());
    let Some(form) = form.filter(|form| form.can_edit) else {
        return Ok(());
    };
    if let (Some(options), Some(what)) = (&form.options, form_of(&details.issue)) {
        save_choices(db, &what, &SavedForm { form, options })?;
    }
    Ok(())
}

pub(super) fn shared_tabs(
    db: &Connection,
    issue: &Issue,
) -> Result<Option<Vec<FieldTab>>, StoreError> {
    match tabs_of(issue) {
        Some(what) => choice(db, &what),
        None => Ok(None),
    }
}

/// Saves what the user can choose when a status change asks for it, unless the form has it anyway.
pub(super) fn share_status_options(
    db: &Connection,
    details: &IssueDetails,
) -> Result<(), StoreError> {
    let content = details.content.as_ref();
    let form = content.and_then(|content| content.form.as_ref());
    let in_form = form
        .filter(|form| form.can_edit)
        .and_then(|form| form.options.as_ref());
    let transitions = details.transitions.iter().flatten();
    // Several status changes can ask for the same field.
    let mut options: BTreeMap<_, _> = transitions
        .flat_map(|transition| &transition.options)
        .collect();
    options.retain(|&field_id, _| !in_form.is_some_and(|form| form.contains_key(field_id)));
    for (field_id, options) in options {
        if let Some(what) = status_options_for(&details.issue, field_id) {
            save_choices(db, &what, options)?;
        }
    }
    Ok(())
}

pub(super) fn shared_form(db: &Connection, issue: &Issue) -> Result<Option<Form>, StoreError> {
    let Some(what) = form_of(issue) else {
        return Ok(None);
    };
    let form: Option<Form> = db
        .query_row(
            "SELECT choices -> '$.form' AS form FROM choices WHERE what = ?1",
            [what],
            |row| read_json(row, "form"),
        )
        .optional()?;
    Ok(form.map(|form| Form {
        is_general: true,
        ..form
    }))
}

fn form_of(issue: &Issue) -> Option<String> {
    shared("edit form", issue)
}

fn tabs_of(issue: &Issue) -> Option<String> {
    shared("field tabs", issue)
}

fn status_options_for(issue: &Issue, field_id: &str) -> Option<String> {
    let what = shared("status options", issue)?;
    Some(format!("{what} {field_id}"))
}

/// Names what all issues of the same project and type share.
fn shared(what: &str, issue: &Issue) -> Option<String> {
    let (project, kind) = (issue.fields.project.as_ref()?, issue.fields.kind.as_ref()?);
    Some(format!("{what} {} {}", project.id, kind.id))
}

/// The options in the form, or what a search has found.
fn options(
    db: &Connection,
    form: &str,
    project_id: &str,
    field_id: &str,
) -> Result<Option<Vec<FieldOption>>, StoreError> {
    let in_form = db
        .query_row(
            "SELECT value AS options FROM choices, json_each(choices, '$.options')
             WHERE what = ?1 AND key = ?2",
            [form, field_id],
            |row| read_json(row, "options"),
        )
        .optional()?;
    if in_form.is_some() {
        return Ok(in_form);
    }
    choice(db, &found_for(project_id, field_id))
}

fn found_for(project_id: &str, field_id: &str) -> String {
    format!("field options {project_id} {field_id}")
}
