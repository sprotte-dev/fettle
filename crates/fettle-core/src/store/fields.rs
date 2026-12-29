//! What the user can enter into the fields of an issue. It depends on the project and the type, so
//! issues share it. That way, it also works for issues that were never opened, and offline.

use std::collections::HashSet;

use rusqlite::{Connection, OptionalExtension, params};
use serde::Serialize;

use super::{
    Store, StoreError, choice, create, issues::issue_in_jira, json, read_ids, read_json,
    save_choices,
};
use crate::{
    fields::{FieldOption, Form, Options},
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
    /// once.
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
        options(&snapshot, &form, &project.id, field_id)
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
    let (project, kind) = (issue.fields.project.as_ref()?, issue.fields.kind.as_ref()?);
    Some(format!("edit form {} {}", project.id, kind.id))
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
    match in_form {
        Some(options) => Ok(Some(options)),
        None => choice(db, &found_for(project_id, field_id)),
    }
}

fn found_for(project_id: &str, field_id: &str) -> String {
    format!("field options {project_id} {field_id}")
}
