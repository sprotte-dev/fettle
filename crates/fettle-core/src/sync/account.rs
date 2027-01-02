//! Logging in and out, and what happens to the saved data then.
//!
//! Only one login can be in use at a time. Whoever calls `log_in` or `log_out` has to stop the
//! `Syncer` of the old one first.

use jiff::civil::Date;
use serde::Serialize;

use super::SyncError;
use crate::{
    credentials::{Credentials, Vault},
    issue::Person,
    jira::{JiraClient, JiraError},
    logins::{Logins, Place},
    store::{Store, StoreError},
};

/// A login that Jira has accepted.
#[derive(Clone)]
pub struct CheckedLogin {
    credentials: Credentials,
    user: Person,
    account: String,
}

/// Why a login does not work, in words for the user. It never contains what they have typed, which
/// could be the token in the wrong field.
#[derive(Debug, PartialEq, Eq, Serialize)]
pub struct LoginProblem {
    /// What the user has to correct, if it is something they have typed.
    pub field: Option<LoginField>,
    pub message: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum LoginField {
    Site,
    /// Jira does not say which of the email and the token is wrong.
    Token,
}

/// Names an account. The email address can change, the user ID cannot.
pub(super) fn name(user: &Person, jira: &JiraClient) -> String {
    format!("{} {}", user.id, jira.host())
}

/// Where the login for this database is saved.
pub(super) fn login_place(store: &Store) -> Result<Place, StoreError> {
    let owner = store.owner()?;
    Ok(owner.map_or(Place::First, |owner| Place::Other(owner.account)))
}

/// Looks for the site before there is a token for it. Returns its address.
pub async fn check_site(site: &str) -> Result<String, LoginProblem> {
    let jira = JiraClient::new(&Credentials {
        site: site.to_owned(),
        email: String::new(),
        token: String::new(),
        token_expires: None,
    })?;
    jira.find_site().await?;
    Ok(jira.site())
}

impl CheckedLogin {
    /// Asks Jira whether the login works, without saving anything.
    pub async fn check(
        site: &str,
        email: &str,
        token: &str,
        token_expires: Option<Date>,
    ) -> Result<Self, LoginProblem> {
        let mut credentials = Credentials {
            site: site.to_owned(),
            email: email.trim().to_owned(),
            token: token.trim().to_owned(),
            token_expires,
        };
        let jira = JiraClient::new(&credentials)?;
        let user = jira.current_user().await?;
        credentials.site = jira.site();
        Ok(Self {
            account: name(&user, &jira),
            credentials,
            user,
        })
    }

    pub fn site(&self) -> &str {
        &self.credentials.site
    }

    pub fn email(&self) -> &str {
        &self.credentials.email
    }

    pub fn token(&self) -> &str {
        &self.credentials.token
    }

    pub fn token_expires(&self) -> Option<Date> {
        self.credentials.token_expires
    }

    /// How many changes of the account that is in use now would have to wait until the user
    /// returns to it. None when this is the same account.
    pub fn changes_left_behind(&self, store: &Store) -> Result<usize, StoreError> {
        let (account, changes) = store.account_changes()?;
        Ok(if account.is_some_and(|account| account != self.account) {
            changes.waiting + changes.rejected.len()
        } else {
            0
        })
    }

    /// Saves the login and switches to its account. The logins for other databases stay. This waits
    /// for other Fettle processes. Returns the other account that this has left, whose files the
    /// caller has to remove.
    pub fn log_in(
        &self,
        store: &mut Store,
        logins: &Logins<impl Vault>,
    ) -> Result<Option<String>, SyncError> {
        let _lock = store.lock_sync()().map_err(StoreError::from)?;
        let place = login_place(store)?;
        // A numbered database never changes its owner, and who has one never gets `fettle.db`.
        let is_wrong = match &place {
            Place::First => logins.accounts().has_numbered(&self.account)?,
            Place::Other(owner) => *owner != self.account,
        };
        if is_wrong {
            return Err(StoreError::OtherAccount.into());
        }
        // In this order, a failure in between is harmless: the next sync switches the account.
        logins.save(&place, &self.account, &self.credentials)?;
        Ok(store.enter_account(&self.account, &self.credentials.site, &self.user)?)
    }
}

/// Forgets the login for this database and everything that was loaded with it. Returns the account
/// that this has left, whose files the caller has to remove.
pub fn log_out(
    store: &mut Store,
    logins: &Logins<impl Vault>,
) -> Result<Option<String>, SyncError> {
    let _lock = store.lock_sync()().map_err(StoreError::from)?;
    logins.remove(&login_place(store)?)?;
    Ok(store.leave_account()?)
}

impl From<JiraError> for LoginProblem {
    fn from(error: JiraError) -> Self {
        let (field, message) = match error {
            JiraError::InvalidSite(_) => (
                Some(LoginField::Site),
                "This is not a Jira Cloud site. Its address looks like my-team.atlassian.net."
                    .to_owned(),
            ),
            JiraError::SiteNotFound(_) => (
                Some(LoginField::Site),
                "There is no Jira site with this name.".to_owned(),
            ),
            JiraError::LoginRejected => (
                Some(LoginField::Token),
                "Jira does not accept this email and API token.".to_owned(),
            ),
            JiraError::Unreachable { .. } => (
                None,
                "Could not reach Jira. Check your internet connection and the site.".to_owned(),
            ),
            JiraError::UnexpectedResponse(_) => (
                None,
                "Something other than Jira has answered. Check the site, and whether your Wi-Fi \
                 asks you to log in first."
                    .to_owned(),
            ),
            error => (None, error.to_string()),
        };
        Self { field, message }
    }
}
