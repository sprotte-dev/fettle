//! What the window needs to change several issues at once.

use std::collections::{BTreeMap, HashMap};

use rusqlite::params;
use serde::Serialize;

use super::{
    Store, StoreError,
    fields::{form_of, shared_form},
    issues::{
        IN_SPRINT, LIST_COLUMNS, Site, expect_account, read_details, read_issue, show_all_changes,
        show_changes,
    },
    json,
    lists::SELECTED,
    queue, read_json, save_setting, sync_state,
};
use crate::{
    change::IssueEdit,
    fields::FormField,
    issue::{Issue, IssueDetails, Transition},
};

/// Issues in which the user can change the same fields.
#[derive(Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FormGroup {
    pub issue_ids: Vec<String>,
    /// Empty when Jira lets the user change nothing. `None` until Fettle has loaded one of them.
    pub fields: Option<Vec<FormField>>,
}

/// How the status of an issue can change.
#[derive(Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StatusChanges {
    pub issue_id: String,
    /// Like in `IssueDetails`. `None` until Fettle has loaded them.
    pub transitions: Option<Vec<Transition>>,
}

impl Store {
    /// The issues without their details, in no particular order. Those that are not saved any more
    /// are missing. With a field, `others` has its value as well, unless it is unknown or outdated.
    pub fn issue_rows(
        &self,
        ids: &[String],
        field_id: Option<&str>,
    ) -> Result<Vec<Issue>, StoreError> {
        let snapshot = self.db.unchecked_transaction()?;
        let Some(state) = sync_state(&snapshot)? else {
            return Ok(Vec::new());
        };
        let unsent = queue::unsent(&snapshot, &state.account)?;
        let site = Site::read(&snapshot)?;
        let mut query = snapshot.prepare(&format!(
            "SELECT {LIST_COLUMNS}, {IN_SPRINT},
                details_ms >= updated_ms AND json_type(content, '$.fields') = 'array' AS is_known,
                (SELECT filled.value -> '$.value' FROM json_each(content, '$.fields') AS filled
                 WHERE filled.value ->> '$.id' = ?2) AS field_value
             FROM issues LEFT JOIN issue_details ON issue_id = issues.id AND ?2 IS NOT NULL
             WHERE issues.id IN (SELECT value FROM json_each(?1))"
        ))?;
        let issues = query.query_map(params![json(&ids), field_id], |row| {
            let mut issue = read_issue(row)?;
            if let Some(field_id) = field_id
                && row.get::<_, Option<bool>>("is_known")? == Some(true)
            {
                let value = read_json(row, "field_value")?;
                let others = &mut issue.fields.others;
                others.entry(field_id.to_owned()).or_insert(value);
            }
            show_changes(&mut issue, &unsent, &state.user, &site);
            Ok(issue)
        })?;
        Ok(issues.collect::<Result<_, _>>()?)
    }

    /// What the user can change in these issues. All with the same project and type share a form, so
    /// this needs no request for each of them.
    pub fn forms_of(&self, ids: &[String]) -> Result<Vec<FormGroup>, StoreError> {
        let snapshot = self.db.unchecked_transaction()?;
        let mut groups: BTreeMap<_, Vec<Issue>> = BTreeMap::new();
        for issue in self.rows_in_jira(ids)? {
            let form = (issue.fields.is_locked, form_of(&issue));
            groups.entry(form).or_default().push(issue);
        }
        let groups = groups.into_iter().map(|((is_locked, _), issues)| {
            let fields = match is_locked {
                true => Some(Vec::new()),
                false => shared_form(&snapshot, &issues[0])?.map(|form| form.fields),
            };
            Ok(FormGroup {
                issue_ids: issues.into_iter().map(|issue| issue.id).collect(),
                fields,
            })
        });
        groups.collect()
    }

    /// How the status of these issues can change, without the optional fields and in no particular
    /// order. Those that are not saved any more are missing.
    ///
    /// Jira decides for each issue what is possible, but what it asks for only depends on the
    /// project and the type. So one of them is enough to know it for all.
    pub fn transitions_of(&self, ids: &[String]) -> Result<Vec<StatusChanges>, StoreError> {
        let snapshot = self.db.unchecked_transaction()?;
        let Some(state) = sync_state(&snapshot)? else {
            return Ok(Vec::new());
        };
        let unsent = queue::unsent(&snapshot, &state.account)?;
        let site = Site::read(&snapshot)?;
        // Comments and attachments would take most of the time.
        let mut query = snapshot.prepare(&format!(
            "SELECT {LIST_COLUMNS}, 0 AS in_sprint, transitions, details_ms, description,
                '[]' AS comments, 0 AS comment_count,
                json_object('fields', content -> '$.fields') AS content
             FROM issues LEFT JOIN issue_details ON issue_id = issues.id
             WHERE issues.id IN (SELECT value FROM json_each(?1))"
        ))?;
        let all = query.query_map([json(&ids)], |row| {
            let mut details = read_details(row)?;
            if !details.is_current() {
                // By now, a field can be empty. The window asks Jira for those that matter.
                details.description = None;
                if let Some(content) = &mut details.content {
                    content.fields = Some(Vec::new());
                }
            }
            show_all_changes(&mut details, &unsent, &state.user, &site);
            Ok(details)
        })?;
        let mut all: Vec<IssueDetails> = all.collect::<Result<_, _>>()?;

        let mut forms = HashMap::new();
        for details in &all {
            let Some(form) = form_of(&details.issue) else {
                continue;
            };
            let ways = details.transitions.iter().flatten();
            for way in ways.filter(|way| way.has_known_form()) {
                let key = (form.clone(), way.id.clone());
                forms.entry(key).or_insert_with(|| way.clone());
            }
        }
        for details in &mut all {
            let form = form_of(&details.issue);
            for way in details.transitions.iter_mut().flatten() {
                let known = form.as_ref().filter(|_| way.has_unknown_form);
                if let Some(known) =
                    known.and_then(|form| forms.get(&(form.clone(), way.id.clone())))
                {
                    way.take_form_of(known);
                }
                way.optional = Some(Vec::new());
            }
            details.ask_only_for_missing();
        }
        let changes = all.into_iter().map(|details| StatusChanges {
            issue_id: details.issue.id,
            transitions: details.transitions,
        });
        Ok(changes.collect())
    }

    fn rows_in_jira(&self, ids: &[String]) -> Result<Vec<Issue>, StoreError> {
        let mut query = self.db.prepare(&format!(
            "SELECT {LIST_COLUMNS}, {IN_SPRINT} FROM issues
             WHERE issues.id IN (SELECT value FROM json_each(?1))"
        ))?;
        let issues = query.query_map([json(&ids)], read_issue)?;
        Ok(issues.collect::<Result<_, _>>()?)
    }

    /// Saves one change for each of the issues, or none at all if one of them is not possible.
    pub fn change_issues_for(
        &mut self,
        account: &str,
        edits: Vec<IssueEdit>,
    ) -> Result<(), StoreError> {
        let transaction = self.write()?;
        expect_account(&transaction, account)?;
        for IssueEdit { id, edit, before } in edits {
            queue::add(&transaction, &id, edit, before)?;
        }
        Ok(transaction.commit()?)
    }

    /// Notes which issues the user has selected and changed. They stay saved, even when that has
    /// taken them out of every list.
    pub fn save_selected_issues(
        &mut self,
        account: &str,
        ids: &[String],
    ) -> Result<(), StoreError> {
        save_setting(&self.db, account, SELECTED, &ids)
    }
}
