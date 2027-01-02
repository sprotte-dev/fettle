use std::{env, io};

use jiff::civil::Date;
use serde::{Deserialize, Serialize};

use crate::store::StoreError;

#[cfg(target_os = "macos")]
mod system {
    pub use security_framework::base::Error;
    use security_framework::passwords::{
        delete_generic_password, get_generic_password, set_generic_password,
    };

    use crate::app;

    pub const NAME: &str = "macOS Keychain";
    /// `errSecItemNotFound` from Apple's Security framework.
    const ITEM_NOT_FOUND: i32 = -25300;
    /// `errSecDataTooLarge`.
    const DATA_TOO_LARGE: i32 = -25302;

    pub fn is_missing(error: &Error) -> bool {
        error.code() == ITEM_NOT_FOUND
    }

    pub fn is_too_long(error: &Error) -> bool {
        error.code() == DATA_TOO_LARGE
    }

    pub fn code(error: &Error) -> Option<i64> {
        Some(error.code().into())
    }

    pub fn load(entry: &str) -> Result<Vec<u8>, Error> {
        get_generic_password(app::ID, entry)
    }

    pub fn save(entry: &str, secret: &[u8]) -> Result<(), Error> {
        set_generic_password(app::ID, entry, secret)
    }

    pub fn clear(entry: &str) -> Result<(), Error> {
        delete_generic_password(app::ID, entry)
    }
}

#[cfg(any(windows, target_os = "linux"))]
mod system {
    use keyring::Entry;
    pub use keyring::Error;

    use crate::app;

    pub const NAME: &str = if cfg!(windows) {
        "Windows Credential Manager"
    } else {
        // Not every desktop has one.
        "system keyring, such as GNOME Keyring or KWallet,"
    };

    pub fn is_missing(error: &Error) -> bool {
        matches!(error, Error::NoEntry)
    }

    pub fn is_too_long(error: &Error) -> bool {
        matches!(error, Error::TooLong(..))
    }

    /// Both systems only give a text.
    pub fn code(_: &Error) -> Option<i64> {
        None
    }

    pub fn load(entry: &str) -> Result<Vec<u8>, Error> {
        Entry::new(app::ID, entry)?.get_secret()
    }

    pub fn save(entry: &str, secret: &[u8]) -> Result<(), Error> {
        Entry::new(app::ID, entry)?.set_secret(secret)
    }

    pub fn clear(entry: &str) -> Result<(), Error> {
        Entry::new(app::ID, entry)?.delete_credential()
    }
}

pub(crate) use system::code as error_code;

#[derive(Debug, thiserror::Error)]
pub enum CredentialsError {
    #[error("You are not logged in.")]
    NotLoggedIn,
    #[error("The {name} could not be used: {0}", name = system::NAME)]
    Keychain(system::Error),
    #[error(
        "The {name} has no room for a login of this length. Check the email and the API token.",
        name = system::NAME
    )]
    TooLong,
    #[error("The saved logins could not be locked: {0}")]
    Lock(io::Error),
    #[error(transparent)]
    Accounts(#[from] StoreError),
    #[error("The saved login is damaged. Log in again.")]
    Damaged,
    #[error("Set FETTLE_SITE, FETTLE_EMAIL and FETTLE_TOKEN together, or none of them.")]
    IncompleteEnvironment,
}

impl From<system::Error> for CredentialsError {
    fn from(error: system::Error) -> Self {
        if system::is_too_long(&error) {
            Self::TooLong
        } else {
            Self::Keychain(error)
        }
    }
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

/// Where secrets are saved, each in an entry with a name. `Logins` knows what is in them. Tests have
/// their own vault, so that none of them touches the Keychain.
pub trait Vault {
    /// Whether all logins share one entry.
    fn has_one_entry(&self) -> bool;
    fn load(&self, entry: &str) -> Result<Option<Vec<u8>>, CredentialsError>;
    /// Replaces the entry in one step. If this fails, it is as before.
    fn save(&self, entry: &str, secret: &[u8]) -> Result<(), CredentialsError>;
    /// Also works if there is no such entry.
    fn clear(&self, entry: &str) -> Result<(), CredentialsError>;
}

/// The macOS Keychain, the Credential Manager of Windows or the Secret Service of a Linux desktop.
pub struct Keychain;

impl Vault for Keychain {
    fn has_one_entry(&self) -> bool {
        cfg!(target_os = "macos")
    }

    fn load(&self, entry: &str) -> Result<Option<Vec<u8>>, CredentialsError> {
        match system::load(entry) {
            Ok(secret) => Ok(Some(secret)),
            Err(error) if system::is_missing(&error) => Ok(None),
            Err(error) => Err(error.into()),
        }
    }

    fn save(&self, entry: &str, secret: &[u8]) -> Result<(), CredentialsError> {
        Ok(system::save(entry, secret)?)
    }

    fn clear(&self, entry: &str) -> Result<(), CredentialsError> {
        match system::clear(entry) {
            Err(error) if !system::is_missing(&error) => Err(error.into()),
            _ => Ok(()),
        }
    }
}

impl Credentials {
    /// The login in the environment variables, with which scripts and tests can run without the
    /// Keychain.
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
