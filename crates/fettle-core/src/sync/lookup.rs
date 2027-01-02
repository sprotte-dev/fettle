//! Requests that the user is waiting for, so they do not queue behind the sync.

use std::slice;

use super::lists::load_blocks;
use crate::{
    fields::{Field, FieldOption, FieldTab, FieldValue},
    issue::{Issue, IssueDetails, OtherSite, Person, Search, find_key},
    jira::{JiraClient, JiraError, filter::Filter},
    store::{Changed, Store, StoreError},
};

#[derive(Debug, thiserror::Error)]
pub enum LookupError {
    #[error(transparent)]
    Jira(#[from] JiraError),
    #[error(transparent)]
    Store(#[from] StoreError),
    #[error("This is not the key or link of an issue.")]
    NoKey,
    #[error(transparent)]
    OtherSite(#[from] OtherSite),
    #[error("{0} does not exist, or you are not allowed to see it.")]
    NotFound(String),
}

/// A login that has worked, with the account it belongs to.
#[derive(Clone)]
pub struct Login {
    pub(super) jira: JiraClient,
    pub(super) account: String,
}

/// What a lookup has found. Saving is a step of its own, because the database cannot be shared
/// with a request that is still running.
pub struct Loaded {
    account: String,
    issue: IssueDetails,
}

/// Like `Loaded`, for what a list shows of several issues.
pub struct LoadedRows {
    account: String,
    issues: Vec<IssueDetails>,
}

impl Login {
    /// Loads everything about an issue, by its ID or key.
    pub async fn issue(&self, id_or_key: &str) -> Result<Loaded, LookupError> {
        let issue = self.jira.find_issue(id_or_key).await?;
        let mut issue = issue.ok_or_else(|| LookupError::NotFound(id_or_key.to_owned()))?;
        if let Some(content) = &mut issue.content {
            // The page also works without them, and asks again the next time.
            let _ = self.jira.add_rights(&issue.issue.id, content).await;
        }
        Ok(Loaded {
            account: self.account.clone(),
            issue,
        })
    }

    /// What lists show of these issues, with one more field. Those that Jira cannot send are missing.
    pub async fn issue_rows(
        &self,
        ids: &[String],
        field_id: &str,
    ) -> Result<Vec<Issue>, JiraError> {
        let loaded = load_blocks(&self.jira, ids, &[field_id.to_owned()], false).await?;
        let issues = loaded.issues.into_iter().map(|mut details| {
            if field_id == "description" {
                // No list shows it, so it is not with the other fields.
                let description = details.description.take().map(FieldValue::LongText);
                let others = &mut details.issue.fields.others;
                others.insert(field_id.to_owned(), description);
            }
            details.issue
        });
        Ok(issues.collect())
    }

    /// How the status of these issues can change, without what Jira asks for. `fields` are those
    /// that lists need.
    pub async fn transitions(
        &self,
        ids: &[String],
        fields: &[String],
    ) -> Result<LoadedRows, JiraError> {
        let loaded = load_blocks(&self.jira, ids, fields, true).await?;
        Ok(LoadedRows {
            account: self.account.clone(),
            issues: loaded.issues,
        })
    }

    /// The tabs of the fields, for this issue and all others like it. `None` when Jira has already
    /// told them, or does not tell.
    pub async fn tabs(&self, issue: &Issue) -> Result<Option<Vec<FieldTab>>, JiraError> {
        self.jira.tabs(issue).await
    }

    /// People who can see the issue, by the beginning of their name.
    pub async fn people(&self, key: &str, query: &str) -> Result<Vec<Person>, JiraError> {
        self.jira.find_people(key, query).await
    }

    /// Like `people`, for the issues of a project.
    pub async fn people_of_project(
        &self,
        project_key: &str,
        query: &str,
    ) -> Result<Vec<Person>, JiraError> {
        self.jira.find_people_in_project(project_key, query).await
    }

    /// What the user can choose for a field in this project. `None` when only the form of an issue
    /// or a type tells.
    pub async fn find_options(
        &self,
        project_id: &str,
        field: &Field,
        query: &str,
    ) -> Result<Option<Vec<FieldOption>>, JiraError> {
        self.jira.find_options(project_id, field, query).await
    }

    /// Searches the names of all filters that the user can see.
    pub async fn find_filters(&self, query: &str) -> Result<Vec<Filter>, JiraError> {
        self.jira.find_filters(query).await
    }

    /// Whether Jira can answer this JQL query. The error says why not.
    pub async fn check_query(&self, jql: &str) -> Result<(), JiraError> {
        self.jira.check_query(jql).await
    }

    /// Searches all of Jira. An issue whose key was typed comes first, then those with the words
    /// in their summary. `project_id` limits the words to one project, but not the key. A link to
    /// another site finds nothing.
    pub async fn find(
        &self,
        query: &str,
        project_id: Option<&str>,
    ) -> Result<Vec<Issue>, JiraError> {
        let Ok(key) = find_key(query, &self.jira.site()) else {
            return Ok(Vec::new());
        };
        let with_key = async {
            match key {
                Some(key) => self.jira.find_issue(&key).await,
                None => Ok(None),
            }
        };
        let (with_key, found) = tokio::try_join!(with_key, self.jira.find(query, project_id))?;
        let search = Search::new(query);
        let (in_summary, elsewhere): (Vec<_>, Vec<_>) = found
            .into_iter()
            .filter(|found| {
                with_key
                    .as_ref()
                    .is_none_or(|known| known.issue.id != found.issue.id)
            })
            .partition(|found| search.finds(&found.issue.key, &found.issue.summary));
        Ok(with_key
            .into_iter()
            .chain(in_summary)
            .chain(elsewhere)
            .map(|details| details.issue)
            .collect())
    }
}

impl LoadedRows {
    pub fn save(&self, store: &mut Store) -> Result<Changed, StoreError> {
        store.save_loaded(&self.account, &self.issues, false)
    }
}

impl Loaded {
    pub fn save(&self, store: &mut Store) -> Result<Changed, StoreError> {
        store.save_loaded(&self.account, slice::from_ref(&self.issue), false)
    }

    /// Saves the issue as recently opened, which also keeps it. Returns its ID.
    pub fn save_as_opened(&self, store: &mut Store) -> Result<(String, Changed), StoreError> {
        let changed = store.save_loaded(&self.account, slice::from_ref(&self.issue), true)?;
        Ok((self.issue.issue.id.clone(), changed))
    }
}

/// The key in what the user has typed or pasted. `site` is the address of the login's site.
pub fn key_of(key_or_link: &str, site: &str) -> Result<String, LookupError> {
    find_key(key_or_link, site)?.ok_or(LookupError::NoKey)
}
