//! What the user can enter into the fields of an issue. It depends on the project and the type, so
//! issues share it. That way, it also works for issues that were never opened, and offline.

use std::collections::{BTreeMap, BTreeSet, HashMap, HashSet};

use rusqlite::{Connection, OptionalExtension};
use serde::Serialize;

use super::{
    Changed, Store, StoreError, choice, create, issues::issue_in_jira, json, list_fields::flags,
    read_ids, read_json, save_choices,
};
use crate::{
    change::{Edit, EntriesEdit},
    fields::{Choice, Field, FieldOption, FieldTab, FieldType, FieldValue, Form, Options},
    issue::{Issue, IssueDetails},
};

#[derive(Serialize)]
struct SavedForm<'a> {
    form: &'a Form,
    options: &'a Options,
}

/// What Jira Software calls its only option of the field for flags. Other than the field, it has no
/// name that stays the same in every language.
const IMPEDIMENT: &str = "Impediment";

/// What flags an issue is saved under this name, next to the form itself.
const FLAG_FORM_NAME: &str = "edit form flags";
/// The same as `shared` for this name, in SQL.
const FLAG_FORM: &str =
    "printf('edit form flags %s %s', fields ->> '$.project.id', fields ->> '$.kind.id')";

/// The fields with several options, each with the one that flags an issue if it is a field for that.
type FlagForm = Vec<(Field, Option<Choice>)>;

/// The option that flags an issue, and its field.
#[derive(PartialEq)]
pub(super) struct Impediment {
    pub field: Field,
    pub option: Choice,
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

    /// What flags an issue as an impediment or takes the flag away. All other options of the field
    /// stay as they are.
    pub fn flag_edit(&self, issue_id: &str, is_flagged: bool) -> Result<Edit, StoreError> {
        let snapshot = self.db.unchecked_transaction()?;
        let issue = issue_in_jira(&snapshot, issue_id)?.ok_or(StoreError::UnknownIssue)?;
        let mut known = impediments(&snapshot, &flags(&snapshot)?)?;
        let Impediment { field, option } = flag_form_of(&issue.issue)
            .and_then(|form| known.remove(&form))
            .ok_or(StoreError::NoFlag)?;
        let (added, removed) = if is_flagged {
            (vec![option], Vec::new())
        } else {
            (Vec::new(), vec![option])
        };
        Ok(Edit::Entries(EntriesEdit {
            field,
            added,
            removed,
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

    /// One issue for every project and type whose form is not known yet, from all lists. The `asked`
    /// and locked ones did not help, because the user cannot change them. Three of them are enough
    /// to give up, and one that is done is the least likely to help.
    pub(crate) fn issues_with_unknown_fields(
        &self,
        asked: &HashSet<String>,
    ) -> Result<Vec<String>, StoreError> {
        read_ids(
            &self.db,
            &format!(
                "WITH known AS (
                    SELECT id, status, fields, {FLAG_FORM} AS form,
                        id IN (SELECT value FROM json_each(?1))
                            OR fields ->> '$.isLocked' IS TRUE AS is_useless
                    FROM issues
                    WHERE fields ->> '$.project.id' IS NOT NULL
                      AND fields ->> '$.kind.id' IS NOT NULL
                      AND id IN (SELECT issue_id FROM list_issues)
                 )
                 SELECT id, min(2 * is_useless + (status ->> '$.category' = 'done')) AS rank
                 FROM known
                 WHERE form NOT IN (SELECT what FROM choices)
                 GROUP BY form
                 HAVING rank < 2 AND sum(is_useless) < 3"
            ),
            [json(asked)],
        )
    }
}

/// Saves the form of this issue for all others like it. One that cannot be changed, for example
/// because it is closed, says nothing about them.
pub(super) fn share_form(db: &Connection, details: &IssueDetails) -> Result<(), StoreError> {
    let Some(form) = details.form().filter(|form| form.can_edit) else {
        return Ok(());
    };
    let issue = &details.issue;
    let (Some(options), Some(what), Some(flag_form)) =
        (&form.options, form_of(issue), shared(FLAG_FORM_NAME, issue))
    else {
        return Ok(());
    };
    save_choices(db, &what, &SavedForm { form, options })?;
    if choice::<FlagForm>(db, &flag_form)?.is_none() {
        // Version 0.7.0 and older have not noted in the issues themselves which ones are locked.
        db.execute(
            &format!(
                "UPDATE issues SET fields = json_set(fields, '$.isLocked', json('true'))
                 WHERE {FLAG_FORM} = ?1 AND EXISTS (
                    SELECT 1 FROM issue_details WHERE issue_id = id AND details_ms >= updated_ms
                    AND content ->> '$.form.canEdit' IS FALSE)"
            ),
            [&flag_form],
        )?;
    }
    // Every list needs this, and a form can have thousands of options. Which field is the one for
    // flags can still be unknown. Jira does not let the user change one of another type.
    let fields = form.fields.iter();
    let fields = fields.filter(|asked| asked.field.kind == FieldType::Choices);
    let fields = fields.map(|asked| {
        let options = options.get(&asked.field.id).filter(|_| !asked.is_required);
        let option = options.and_then(|options| impediment_in(options, asked.has_retired_options));
        (asked.field.clone(), option.cloned())
    });
    save_choices(db, &flag_form, &fields.collect::<FlagForm>())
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
    let in_form = details
        .form()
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

/// How to flag an issue, by what `flag_form_of` returns for it. Missing where the user cannot do
/// that, or where more than one field or option could be meant. `flags` are the IDs of the fields.
pub(super) fn impediments(
    db: &Connection,
    flags: &[String],
) -> Result<HashMap<String, Impediment>, StoreError> {
    if flags.is_empty() {
        return Ok(HashMap::new());
    }
    let mut query =
        db.prepare_cached("SELECT what, choices FROM choices WHERE what GLOB 'edit form flags *'")?;
    let forms = query.query_map([], |row| {
        let fields: FlagForm = read_json(row, "choices")?;
        let mut fields = fields
            .into_iter()
            .filter(|(field, _)| flags.contains(&field.id));
        let (Some((field, Some(option))), None) = (fields.next(), fields.next()) else {
            return Ok(None);
        };
        Ok(Some((row.get("what")?, Impediment { field, option })))
    })?;
    Ok(forms
        .filter_map(Result::transpose)
        .collect::<Result<_, _>>()?)
}

/// The issues whose `flag_form_of` is one of these.
pub(super) fn issues_with_flag_form(
    db: &Connection,
    forms: &BTreeSet<String>,
) -> Result<Vec<String>, StoreError> {
    read_ids(
        db,
        &format!("SELECT id FROM issues WHERE {FLAG_FORM} IN (SELECT value FROM json_each(?1))"),
        [json(forms)],
    )
}

/// The only option, or the one with Jira's own name if a site has added others.
fn impediment_in(options: &[FieldOption], has_retired: bool) -> Option<&Choice> {
    let is_only = options.len() == 1 && !has_retired;
    let options = options.iter().map(|option| &option.choice);
    let mut meant = options.filter(|option| is_only || option.name == IMPEDIMENT);
    let first = meant.next()?;
    meant.next().is_none().then_some(first)
}

pub(super) fn form_of(issue: &Issue) -> Option<String> {
    shared("edit form", issue)
}

/// `None` when the user can change nothing in the issue.
pub(super) fn flag_form_of(issue: &Issue) -> Option<String> {
    shared(FLAG_FORM_NAME, issue).filter(|_| !issue.fields.is_locked)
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
