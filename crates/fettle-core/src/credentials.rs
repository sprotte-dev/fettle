use std::env;

use security_framework::passwords::{get_generic_password, set_generic_password};
use serde::{Deserialize, Serialize};

const SERVICE: &str = "dev.sprotte.fettle";
const ACCOUNT: &str = "jira";
/// `errSecItemNotFound` from Apple's Security framework.
const ITEM_NOT_FOUND: i32 = -25300;

#[derive(Debug, thiserror::Error)]
pub enum CredentialsError {
    #[error("You are not logged in. Run `fettle-cli login` in the terminal.")]
    NotLoggedIn,
    #[error("The macOS Keychain could not be used: {0}")]
    Keychain(#[from] security_framework::base::Error),
    #[error("The saved login is damaged. Log in again.")]
    Damaged(#[source] serde_json::Error),
    #[error("Set FETTLE_SITE, FETTLE_EMAIL and FETTLE_TOKEN together, or none of them.")]
    IncompleteEnvironment,
}

/// A Jira login. It has no `Debug` so the token cannot end up in logs.
#[derive(PartialEq, Eq, Serialize, Deserialize)]
pub struct Credentials {
    pub site: String,
    pub email: String,
    pub token: String,
}

impl Credentials {
    /// Saves the login in the macOS Keychain and replaces an earlier one.
    pub fn save(&self) -> Result<(), CredentialsError> {
        self.save_as(SERVICE)
    }

    /// The environment variables take precedence over the saved login, so that scripts and tests
    /// can run without the Keychain.
    pub fn load() -> Result<Self, CredentialsError> {
        match ["FETTLE_SITE", "FETTLE_EMAIL", "FETTLE_TOKEN"].map(|name| env::var(name).ok()) {
            [Some(site), Some(email), Some(token)] => Ok(Self { site, email, token }),
            [None, None, None] => Self::load_from(SERVICE)?.ok_or(CredentialsError::NotLoggedIn),
            _ => Err(CredentialsError::IncompleteEnvironment),
        }
    }

    // Site, email and token share one Keychain item so that they always belong together.
    fn save_as(&self, service: &str) -> Result<(), CredentialsError> {
        let json = serde_json::to_vec(self).expect("a login is valid JSON");
        Ok(set_generic_password(service, ACCOUNT, &json)?)
    }

    fn load_from(service: &str) -> Result<Option<Self>, CredentialsError> {
        match get_generic_password(service, ACCOUNT) {
            Ok(json) => serde_json::from_slice(&json)
                .map(Some)
                .map_err(CredentialsError::Damaged),
            Err(error) if error.code() == ITEM_NOT_FOUND => Ok(None),
            Err(error) => Err(error.into()),
        }
    }
}

#[cfg(test)]
mod tests {
    use security_framework::passwords::delete_generic_password;

    use super::*;

    /// A Keychain item of its own, so tests never touch the real login.
    struct TestService(String);

    impl TestService {
        fn new(name: &str) -> Self {
            Self(format!("{SERVICE}.test-{name}-{}", std::process::id()))
        }
    }

    impl Drop for TestService {
        fn drop(&mut self) {
            let _ = delete_generic_password(&self.0, ACCOUNT);
        }
    }

    fn login(token: &str) -> Credentials {
        Credentials {
            site: "example.atlassian.net".into(),
            email: "demo@example.com".into(),
            token: token.into(),
        }
    }

    #[test]
    fn a_new_login_replaces_the_saved_one() {
        let service = TestService::new("replace");
        login("old").save_as(&service.0).unwrap();
        login("new").save_as(&service.0).unwrap();

        let saved = Credentials::load_from(&service.0).unwrap().unwrap();

        assert_eq!(saved.site, "example.atlassian.net");
        assert_eq!(saved.email, "demo@example.com");
        assert_eq!(saved.token, "new");
    }

    #[test]
    fn reports_when_no_login_is_saved() {
        let service = TestService::new("missing");

        assert!(Credentials::load_from(&service.0).unwrap().is_none());
    }
}
