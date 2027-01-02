//! Creates issues while the user waits for it.

use super::lookup::Login;
use crate::{
    create::{Attempt, CreateForm, CreateType, Creation, NewIssue},
    issue::{IssueDetails, Person},
    jira::{JiraError, create::Sent},
    store::{Changed, Store, StoreError},
};

/// What Jira has answered. Saving is a step of its own, like for a lookup.
pub struct Answer {
    account: String,
    creation: Creation,
    /// The issue that Jira has confirmed, also when it could not be loaded.
    issue_id: Option<String>,
    issue: Option<IssueDetails>,
}

impl Login {
    pub async fn create_types(&self, project_id: &str) -> Result<Vec<CreateType>, JiraError> {
        self.jira.create_types(project_id).await
    }

    pub async fn create_form(
        &self,
        project_id: &str,
        type_id: &str,
    ) -> Result<CreateForm, JiraError> {
        self.jira.create_form(project_id, type_id).await
    }

    pub async fn assignable_people(&self, project_key: &str) -> Result<Vec<Person>, JiraError> {
        self.jira.assignable_people(project_key).await
    }

    /// The account that everything loaded with this login belongs to.
    pub fn account(&self) -> &str {
        &self.account
    }

    /// Sends the issue once. `attempt` has to be saved before, see `Store::begin_creation`. After an
    /// error, Jira does not have the issue.
    pub async fn create(&self, new: &NewIssue, attempt: &Attempt) -> Result<Answer, JiraError> {
        // Without a connection, this fails before anything is sent. A connection from before the
        // Mac was offline would otherwise leave open whether Jira has the issue.
        let user = self.jira.current_user().await?;
        Ok(match self.jira.create(new, attempt, &user.id).await? {
            Sent::Created { id, key } => self.created(&id, key).await,
            Sent::Refused(refusal) => self.answer(Creation::Refused {
                reason: refusal.error_messages.join(" "),
                fields: refusal.errors,
            }),
            Sent::Unknown(error) => self.answer(Creation::Unknown {
                reason: error.to_string(),
            }),
        })
    }

    /// Sends an issue again that Jira may have from the first time. It keeps its attempt whatever
    /// happens, so that Fettle still recognizes the first one if it arrives late.
    pub async fn create_again(
        &self,
        new: &NewIssue,
        attempt: &Attempt,
    ) -> Result<Answer, JiraError> {
        if let Some(found) = self.find_created(attempt).await? {
            return Ok(found);
        }
        let mut answer = self.create(new, attempt).await?;
        if let Creation::Refused { reason, fields } = answer.creation {
            let reasons = [reason].into_iter().chain(fields.into_values());
            let reasons: Vec<_> = reasons.filter(|reason| !reason.is_empty()).collect();
            answer.creation = Creation::Unknown {
                reason: reasons.join(" "),
            };
        }
        Ok(answer)
    }

    /// Looks for an issue after a lost response. `None` when Jira does not show it (yet).
    pub async fn find_created(&self, attempt: &Attempt) -> Result<Option<Answer>, JiraError> {
        let id = match &attempt.issue_id {
            Some(id) => id.clone(),
            None => match self.jira.find_created(attempt).await? {
                Some(id) => id,
                None => return Ok(None),
            },
        };
        let issue = self.jira.issue(&id).await?;
        let key = issue.issue.key.clone();
        Ok(Some(Answer {
            issue: Some(issue),
            ..self.answer(Creation::Created { key, id: Some(id) })
        }))
    }

    async fn created(&self, id: &str, key: String) -> Answer {
        // Jira has the issue, even if it cannot show it right now.
        let issue = self.jira.issue(id).await.ok();
        let loaded = issue.as_ref().map(|_| id.to_owned());
        Answer {
            issue_id: Some(id.to_owned()),
            issue,
            ..self.answer(Creation::Created { key, id: loaded })
        }
    }

    fn answer(&self, creation: Creation) -> Answer {
        Answer {
            account: self.account.clone(),
            creation,
            issue_id: None,
            issue: None,
        }
    }
}

impl Answer {
    /// For an issue that still gets its pictures, which needs the issue itself. Until it is loaded,
    /// it counts as lost, so that the attempt and the draft stay and the user can look for it.
    pub fn expect_issue(mut self) -> Self {
        if let Creation::Created { key, id: None } = &self.creation {
            self.creation = Creation::Unknown {
                reason: format!("It may be {key}, which Fettle could not load yet."),
            };
        }
        self
    }

    pub fn save(&self, store: &mut Store) -> Result<Changed, StoreError> {
        match self.creation {
            Creation::Created { .. } => store.save_created(&self.account, self.issue.as_ref()),
            Creation::Refused { .. } => {
                store.forget_attempt(&self.account)?;
                Ok(Changed::default())
            }
            Creation::Unknown { .. } => {
                if let Some(id) = &self.issue_id {
                    store.note_created(&self.account, id)?;
                }
                Ok(Changed::default())
            }
        }
    }

    pub fn into_creation(self) -> Creation {
        self.creation
    }
}
