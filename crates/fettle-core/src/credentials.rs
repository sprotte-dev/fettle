use std::env;

use security_framework::passwords::{
    delete_generic_password, get_generic_password, set_generic_password,
};
use serde::{Deserialize, Serialize};

use crate::app;

const ACCOUNT: &str = "jira";
/// `errSecItemNotFound` from Apple's Security framework.
const ITEM_NOT_FOUND: i32 = -25300;

#[derive(Debug, thiserror::Error)]
pub enum CredentialsError {
    #[error("You are not logged in.")]
    NotLoggedIn,
    #[error("The macOS Keychain could not be used: {0}")]
    Keychain(#[from] security_framework::base::Error),
    #[error("The saved login is damaged. Log in again.")]
    Damaged,
    #[error("Set FETTLE_SITE, FETTLE_EMAIL and FETTLE_TOKEN together, or none of them.")]
    IncompleteEnvironment,
}

/// A Jira login. It has no `Debug` so the token cannot end up in logs.
#[derive(Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Credentials {
    pub site: String,
    pub email: String,
    pub token: String,
}

/// Where the login is saved. Tests have their own, so that none of them touches the Keychain.
pub trait Vault {
    fn load(&self) -> Result<Option<Credentials>, CredentialsError>;
    /// Replaces an earlier login.
    fn save(&self, credentials: &Credentials) -> Result<(), CredentialsError>;
    fn clear(&self) -> Result<(), CredentialsError>;
}

/// The macOS Keychain.
pub struct Keychain;

impl Vault for Keychain {
    fn load(&self) -> Result<Option<Credentials>, CredentialsError> {
        match get_generic_password(app::ID, ACCOUNT) {
            // The reason could contain parts of the login.
            Ok(json) => serde_json::from_slice(&json)
                .map(Some)
                .map_err(|_| CredentialsError::Damaged),
            Err(error) if error.code() == ITEM_NOT_FOUND => Ok(None),
            Err(error) => Err(error.into()),
        }
    }

    // Site, email and token share one Keychain item so that they always belong together.
    fn save(&self, credentials: &Credentials) -> Result<(), CredentialsError> {
        let json = serde_json::to_vec(credentials).expect("a login is valid JSON");
        Ok(set_generic_password(app::ID, ACCOUNT, &json)?)
    }

    fn clear(&self) -> Result<(), CredentialsError> {
        match delete_generic_password(app::ID, ACCOUNT) {
            Err(error) if error.code() != ITEM_NOT_FOUND => Err(error.into()),
            _ => Ok(()),
        }
    }
}

impl Credentials {
    /// The environment variables take precedence over the saved login, so that scripts and tests
    /// can run without the Keychain.
    pub fn load() -> Result<Self, CredentialsError> {
        match Self::from_environment()? {
            Some(credentials) => Ok(credentials),
            None => Keychain.load()?.ok_or(CredentialsError::NotLoggedIn),
        }
    }

    pub fn from_environment() -> Result<Option<Self>, CredentialsError> {
        match ["FETTLE_SITE", "FETTLE_EMAIL", "FETTLE_TOKEN"].map(|name| env::var(name).ok()) {
            [Some(site), Some(email), Some(token)] => Ok(Some(Self { site, email, token })),
            [None, None, None] => Ok(None),
            _ => Err(CredentialsError::IncompleteEnvironment),
        }
    }
}
