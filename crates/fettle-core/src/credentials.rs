use std::env;

use jiff::civil::Date;
use serde::{Deserialize, Serialize};

const ACCOUNT: &str = "jira";

#[cfg(target_os = "macos")]
mod system {
    pub use security_framework::base::Error;
    use security_framework::passwords::{
        delete_generic_password, get_generic_password, set_generic_password,
    };

    use super::ACCOUNT;
    use crate::app;

    pub const NAME: &str = "macOS Keychain";
    /// `errSecItemNotFound` from Apple's Security framework.
    const ITEM_NOT_FOUND: i32 = -25300;

    pub fn is_missing(error: &Error) -> bool {
        error.code() == ITEM_NOT_FOUND
    }

    pub fn code(error: &Error) -> Option<i64> {
        Some(error.code().into())
    }

    pub fn load() -> Result<Vec<u8>, Error> {
        get_generic_password(app::ID, ACCOUNT)
    }

    pub fn save(secret: &[u8]) -> Result<(), Error> {
        set_generic_password(app::ID, ACCOUNT, secret)
    }

    pub fn clear() -> Result<(), Error> {
        delete_generic_password(app::ID, ACCOUNT)
    }
}

#[cfg(any(windows, target_os = "linux"))]
mod system {
    use keyring::Entry;
    pub use keyring::Error;

    use super::ACCOUNT;
    use crate::app;

    pub const NAME: &str = if cfg!(windows) {
        "Windows Credential Manager"
    } else {
        // Not every desktop has one.
        "system keyring, such as GNOME Keyring or KWallet,"
    };

    fn entry() -> Result<Entry, Error> {
        Entry::new(app::ID, ACCOUNT)
    }

    pub fn is_missing(error: &Error) -> bool {
        matches!(error, Error::NoEntry)
    }

    /// Both systems only give a text.
    pub fn code(_: &Error) -> Option<i64> {
        None
    }

    pub fn load() -> Result<Vec<u8>, Error> {
        entry()?.get_secret()
    }

    pub fn save(secret: &[u8]) -> Result<(), Error> {
        entry()?.set_secret(secret)
    }

    pub fn clear() -> Result<(), Error> {
        entry()?.delete_credential()
    }
}

pub(crate) use system::code as error_code;

#[derive(Debug, thiserror::Error)]
pub enum CredentialsError {
    #[error("You are not logged in.")]
    NotLoggedIn,
    #[error("The {name} could not be used: {0}", name = system::NAME)]
    Keychain(#[from] system::Error),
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
    /// The last day of the token, as far as the user has said. Jira does not tell.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub token_expires: Option<Date>,
}

/// Where the login is saved. Tests have their own, so that none of them touches the Keychain.
pub trait Vault {
    fn load(&self) -> Result<Option<Credentials>, CredentialsError>;
    /// Replaces an earlier login.
    fn save(&self, credentials: &Credentials) -> Result<(), CredentialsError>;
    fn clear(&self) -> Result<(), CredentialsError>;
}

/// The macOS Keychain, the Credential Manager of Windows or the Secret Service of a Linux desktop.
pub struct Keychain;

impl Vault for Keychain {
    fn load(&self) -> Result<Option<Credentials>, CredentialsError> {
        match system::load() {
            // The reason could contain parts of the login.
            Ok(json) => serde_json::from_slice(&json)
                .map(Some)
                .map_err(|_| CredentialsError::Damaged),
            Err(error) if system::is_missing(&error) => Ok(None),
            Err(error) => Err(error.into()),
        }
    }

    // Site, email and token share one item so that they always belong together.
    fn save(&self, credentials: &Credentials) -> Result<(), CredentialsError> {
        let json = serde_json::to_vec(credentials).expect("a login is valid JSON");
        Ok(system::save(&json)?)
    }

    fn clear(&self) -> Result<(), CredentialsError> {
        match system::clear() {
            Err(error) if !system::is_missing(&error) => Err(error.into()),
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
            [Some(site), Some(email), Some(token)] => Ok(Some(Self {
                site,
                email,
                token,
                token_expires: None,
            })),
            [None, None, None] => Ok(None),
            _ => Err(CredentialsError::IncompleteEnvironment),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_login_from_before_the_expiry_was_known_still_works() {
        let old = r#"{"site":"demo","email":"me@example.com","token":"secret"}"#;
        let login: Credentials = serde_json::from_str(old).unwrap();
        assert_eq!(login.token_expires, None);
    }
}
