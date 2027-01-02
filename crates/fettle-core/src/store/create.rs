//! The unfinished new issue, and what the user can choose for it.

use rusqlite::OptionalExtension;
use serde::Serialize;
use serde_json::Value;

use super::{
    Changed, Store, StoreError, choice,
    issues::{MOST_PARENTS, expect_account, save_all},
    json,
    lists::{account, add_to_list, find_list, keep},
    read_json,
    releases::releases_with,
    save_choices, save_setting, setting, sync_state,
};
use crate::{
    create::{Attempt, CreateForm, CreateType, Unfinished},
    issue::{Issue, IssueDetails},
    list::ListId,
};

const DRAFT: &str = "newIssue";
/// Apart from the draft, so that the window cannot overwrite it.
const ATTEMPT: &str = "newIssueAttempt";

impl Store {
    pub fn unfinished_issue(&self) -> Result<Unfinished, StoreError> {
        let snapshot = self.db.unchecked_transaction()?;
        let account = account(&snapshot)?;
        Ok(Unfinished {
            draft: setting(&snapshot, &account, DRAFT)?,
            attempt: setting(&snapshot, &account, ATTEMPT)?,
            account,
        })
    }

    /// Keeps an unfinished new issue. `None` removes it. The user can have switched to another
    /// account since they wrote it, which must not get it.
    pub fn save_new_issue(&self, account: &str, draft: Option<&Value>) -> Result<(), StoreError> {
        if let Some(draft) = draft {
            return save_setting(&self.db, account, DRAFT, draft);
        }
        self.db.execute(
            "DELETE FROM settings WHERE account = ?1 AND name = ?2",
            [account, DRAFT],
        )?;
        Ok(())
    }

    /// Notes that a new issue is about to be sent. Fails while the last one is on its way or may
    /// have arrived.
    pub fn begin_creation(
        &mut self,
        account: &str,
        project_id: &str,
    ) -> Result<Attempt, StoreError> {
        self.begin_creation_with_draft(account, project_id, None)
    }

    /// Keeps the draft with its attempt even if the last autosave failed. Older callers
    /// without a draft keep the one already saved.
    pub fn begin_creation_with_draft(
        &mut self,
        account: &str,
        project_id: &str,
        draft: Option<&Value>,
    ) -> Result<Attempt, StoreError> {
        let started = jiff::Timestamp::now();
        let attempt = Attempt {
            mark: format!("new-{}", started.as_millisecond()),
            project_id: project_id.to_owned(),
            started,
            issue_id: None,
        };
        let transaction = self.write()?;
        expect_account(&transaction, account)?;
        let rows = transaction.execute(
            "INSERT OR IGNORE INTO settings (account, name, value) VALUES (?1, ?2, ?3)",
            [account, ATTEMPT, &json(&attempt)],
        )?;
        if rows == 0 {
            return Err(StoreError::AlreadyCreating);
        }
        if let Some(draft) = draft {
            save_setting(&transaction, account, DRAFT, draft)?;
        }
        transaction.commit()?;
        Ok(attempt)
    }

    /// The new issue that was sent last, unless Fettle knows what became of it.
    pub fn attempt(&self, account: &str) -> Result<Option<Attempt>, StoreError> {
        setting(&self.db, account, ATTEMPT)
    }

    /// Notes which issue Jira has created, so that Fettle never has to search for it.
    pub(crate) fn note_created(&self, account: &str, issue_id: &str) -> Result<(), StoreError> {
        self.db.execute(
            "UPDATE settings SET value = json_set(value, '$.issueId', ?3)
             WHERE account = ?1 AND name = ?2",
            [account, ATTEMPT, issue_id],
        )?;
        Ok(())
    }

    /// Allows another attempt, because Jira does not have the issue or the user says so.
    pub fn forget_attempt(&self, account: &str) -> Result<(), StoreError> {
        self.db.execute(
            "DELETE FROM settings WHERE account = ?1 AND name = ?2",
            [account, ATTEMPT],
        )?;
        Ok(())
    }

    /// Saves an issue that Fettle has just created and puts it into the lists it belongs to. What
    /// the user has typed for it is no longer needed. Without `issue`, it could not be loaded.
    pub(crate) fn save_created(
        &mut self,
        account: &str,
        issue: Option<&IssueDetails>,
    ) -> Result<Changed, StoreError> {
        let transaction = self.write()?;
        transaction.execute(
            "DELETE FROM settings WHERE account = ?1 AND name IN (?2, ?3)",
            [account, DRAFT, ATTEMPT],
        )?;
        let state = sync_state(&transaction)?.filter(|state| state.account == account);
        let mut changed = Changed::default();
        if let (Some(details), Some(state)) = (issue, state) {
            let Issue {
                id,
                assignee,
                fields,
                ..
            } = &details.issue;
            changed = keep(&transaction, id)?;
            if assignee.as_ref().is_some_and(|a| a.id == state.user.id)
                && add_to_list(&transaction, &ListId::Mine, id)?
            {
                changed.lists.insert(ListId::Mine);
            }
            if let Some(project) = &fields.project {
                let list = ListId::Project(project.id.clone());
                // Only chosen projects have a list.
                if find_list(&transaction, &list)?.is_some()
                    && add_to_list(&transaction, &list, id)?
                {
                    changed.lists.insert(list);
                }
            }
            for list in releases_with(&transaction, details)? {
                if add_to_list(&transaction, &list, id)? {
                    changed.lists.insert(list);
                }
            }
            changed.issues = save_all(&transaction, std::slice::from_ref(details))?;
            changed.add_lists(&transaction)?;
        }
        transaction.commit()?;
        Ok(changed)
    }

    /// `None` until they were loaded once.
    pub fn create_types(&self, project_id: &str) -> Result<Option<Vec<CreateType>>, StoreError> {
        choice(&self.db, &types_of(project_id))
    }

    pub fn save_create_types(
        &mut self,
        account: &str,
        project_id: &str,
        types: &[CreateType],
    ) -> Result<(), StoreError> {
        self.save_choice(account, &types_of(project_id), &types)
    }

    /// `None` until it was loaded once.
    pub fn create_form(
        &self,
        project_id: &str,
        type_id: &str,
    ) -> Result<Option<CreateForm>, StoreError> {
        // What older versions have saved lacks most fields.
        let form = self.db.query_row(
            "SELECT choices FROM choices WHERE what = ?1 AND choices -> '$.others' IS NOT NULL",
            [form_of(project_id, type_id)],
            |row| read_json(row, "choices"),
        );
        Ok(form.optional()?)
    }

    pub fn save_create_form(
        &mut self,
        account: &str,
        project_id: &str,
        type_id: &str,
        form: &CreateForm,
    ) -> Result<(), StoreError> {
        self.save_choice(account, &form_of(project_id, type_id), form)
    }

    /// Saves what was loaded with this account, unless the user has switched to another.
    pub(super) fn save_choice(
        &mut self,
        account: &str,
        what: &str,
        choice: &impl Serialize,
    ) -> Result<(), StoreError> {
        let transaction = self.write()?;
        expect_account(&transaction, account)?;
        save_choices(&transaction, what, choice)?;
        Ok(transaction.commit()?)
    }

    /// Saved issues of the project that a new one can belong to, at most 100. Those of the
    /// `preferred` types come first.
    pub fn parents_in_project(
        &self,
        project_id: &str,
        preferred: &[String],
        query: &str,
    ) -> Result<Vec<Issue>, StoreError> {
        let mut parents = self.search_in(
            "issues WHERE fields ->> '$.project.id' = ?1
             AND fields ->> '$.kind.isSubtask' IS NOT TRUE
             ORDER BY fields ->> '$.kind.id' IN (SELECT value FROM json_each(?2)) DESC,
                updated_ms DESC, id",
            [project_id, &json(&preferred)],
            query,
            MOST_PARENTS,
        )?;
        parents.sort_by_key(|issue| {
            let kind = issue.fields.kind.as_ref();
            !kind.is_some_and(|kind| preferred.contains(&kind.id))
        });
        Ok(parents)
    }

    /// The page of a project in the browser.
    pub fn project_url(&self, id: &str) -> Result<String, StoreError> {
        let url = self
            .db
            .query_row(
                "SELECT site || '/browse/' || key FROM projects JOIN sync USING (account)
                 WHERE projects.id = ?1",
                [id],
                |row| row.get(0),
            )
            .optional()?;
        url.ok_or(StoreError::UnknownProject)
    }
}

fn types_of(project_id: &str) -> String {
    format!("create types {project_id}")
}

pub(super) fn form_of(project_id: &str, type_id: &str) -> String {
    format!("create form {project_id} {type_id}")
}
