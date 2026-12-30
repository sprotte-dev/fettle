//! Managing releases. Jira has to agree first, because only some users may change them.

use super::lookup::Login;
use crate::{
    jira::JiraError,
    list::{NewRelease, Release, ReleaseChange},
    store::{Changed, Store, StoreError},
};

/// What Jira has done. Saving is a step of its own, like for a lookup.
pub struct ReleaseOutcome {
    account: String,
    release: Outcome,
}

enum Outcome {
    Saved(Release),
    Deleted(String),
}

impl Login {
    pub async fn create_release(
        &self,
        project_id: &str,
        new: &NewRelease,
    ) -> Result<ReleaseOutcome, JiraError> {
        let created = self.jira.create_release(project_id, new).await?;
        Ok(self.outcome(Outcome::Saved(created)))
    }

    pub async fn change_release(
        &self,
        id: &str,
        change: &ReleaseChange,
    ) -> Result<ReleaseOutcome, JiraError> {
        let changed = self.jira.change_release(id, change).await?;
        Ok(self.outcome(Outcome::Saved(changed)))
    }

    /// The issues get the other release instead, or none.
    pub async fn delete_release(
        &self,
        id: &str,
        move_to: Option<&str>,
    ) -> Result<ReleaseOutcome, JiraError> {
        self.jira.delete_release(id, move_to).await?;
        Ok(self.outcome(Outcome::Deleted(id.to_owned())))
    }

    /// How many issues Jira would move when this release is finished.
    pub async fn count_unresolved(&self, id: &str) -> Result<u64, JiraError> {
        self.jira.count_unresolved(id).await
    }

    fn outcome(&self, release: Outcome) -> ReleaseOutcome {
        ReleaseOutcome {
            account: self.account.clone(),
            release,
        }
    }
}

impl ReleaseOutcome {
    pub fn id(&self) -> &str {
        match &self.release {
            Outcome::Saved(release) => &release.id,
            Outcome::Deleted(id) => id,
        }
    }

    pub fn save(&self, store: &mut Store) -> Result<Changed, StoreError> {
        match &self.release {
            Outcome::Saved(release) => store.save_release(&self.account, release),
            Outcome::Deleted(id) => store.remove_release(&self.account, id),
        }
    }
}
