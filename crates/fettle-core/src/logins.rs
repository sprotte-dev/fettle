//! The saved logins of all accounts.
//!
//! An older Fettle only knows one login, in the entry `jira`. This stays the login for `fettle.db`.
//! Where all others are depends on the system:
//!
//! - **Mac:** in the same entry, in a field that an older Fettle ignores. Without a certificate from
//!   Apple, macOS asks for the password again for every entry after an update.
//! - **Windows and Linux:** each in an entry of its own, because an entry of the Windows Credential
//!   Manager only has room for a few logins. Nobody is asked about them there.
//!
//! Where logins share an entry, `logins.lock` keeps two processes from replacing each other's. It
//! comes after the lock of a sync, and nobody takes another lock while holding it. Whoever holds
//! `accounts.lock` must never wait for it, because macOS can ask the user meanwhile, which takes any
//! amount of time.

use std::{
    collections::HashMap,
    fs::{self, File},
    io, mem,
};

use serde::{Deserialize, Deserializer, Serialize, de::DeserializeOwned};
use serde_json::{Map, Value};

use crate::{
    accounts::Accounts,
    credentials::{Credentials, CredentialsError, Vault},
};

/// The only entry that an older Fettle knows.
const FIRST: &str = "jira";

/// Which login.
#[derive(Debug, Clone, PartialEq, Eq, Hash)]
pub enum Place {
    /// The one for `fettle.db`, no matter whose that is.
    First,
    /// The one of this account, which has a numbered database.
    Other(String),
}

impl Place {
    fn entry(&self) -> String {
        match self {
            Self::First => FIRST.to_owned(),
            Self::Other(account) => format!("{FIRST} {account}"),
        }
    }
}

/// It has no `Debug`, like the login in it.
#[derive(Clone, Serialize, Deserialize)]
pub struct SavedLogin {
    #[serde(flatten)]
    pub credentials: Credentials,
    /// The name of its account. None if an older Fettle has saved it. Then only Jira can say whose it
    /// is: after a crash, `fettle.db` can still belong to the account from before. An update does not
    /// add it, because on a Mac this could be one more question. The next login does.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub account: Option<String>,
}

/// All logins as they were at one moment, or why one could not be read.
pub struct SavedLogins(HashMap<Place, Result<SavedLogin, CredentialsError>>);

impl SavedLogins {
    pub fn take(&mut self, place: &Place) -> Result<SavedLogin, CredentialsError> {
        let login = self.0.remove(place);
        login.unwrap_or(Err(CredentialsError::NotLoggedIn))
    }
}

/// The entry of a Mac. What a login consists of does not matter here, and a login that this version
/// cannot read stays as it is.
#[derive(Default, Serialize, Deserialize)]
struct Item {
    /// The fields of the first login, where an older Fettle looks for them. Empty without one.
    #[serde(flatten)]
    first: Map<String, Value>,
    /// By the name of their account.
    #[serde(
        default,
        deserialize_with = "read_others",
        skip_serializing_if = "Map::is_empty"
    )]
    others: Map<String, Value>,
}

/// If they are damaged, the first login still works, as in an older Fettle.
fn read_others<'de, D: Deserializer<'de>>(others: D) -> Result<Map<String, Value>, D::Error> {
    Ok(match Value::deserialize(others)? {
        Value::Object(others) => others,
        _ => Map::new(),
    })
}

impl Item {
    fn logins(self) -> SavedLogins {
        let others = self.others.into_iter();
        let others = others.map(|(account, login)| (Place::Other(account), login));
        let first = (!self.first.is_empty()).then(|| (Place::First, self.first.into()));
        let logins = others.chain(first).map(|(place, login)| {
            let login = check(&place, serde_json::from_value(login).ok());
            (place, login)
        });
        SavedLogins(logins.collect())
    }
}

pub struct Logins<V> {
    vault: V,
    accounts: Accounts,
}

impl<V: Vault> Logins<V> {
    pub fn new(vault: V, accounts: Accounts) -> Self {
        Self { vault, accounts }
    }

    pub fn accounts(&self) -> &Accounts {
        &self.accounts
    }

    /// Reads the logins of all accounts. On a Mac, this is one question at most, so call it once
    /// instead of for every account.
    pub fn load(&self) -> Result<SavedLogins, CredentialsError> {
        let accounts = self.accounts.read()?.accounts.into_iter();
        let others = accounts.filter(|account| !self.accounts.is_first(account));
        let places = [Place::First]
            .into_iter()
            .chain(others.map(|account| Place::Other(account.name)));
        if !self.vault.has_one_entry() {
            let logins = places.filter_map(|place| {
                let json = self.vault.load(&place.entry()).transpose()?;
                let login = json.and_then(|json| check(&place, parse(&json)));
                Some((place, login))
            });
            return Ok(SavedLogins(logins.collect()));
        }
        let Some(json) = self.vault.load(FIRST)? else {
            return Ok(SavedLogins(HashMap::new()));
        };
        Ok(match parse::<Item>(&json) {
            Some(item) => item.logins(),
            None => {
                let logins = places.map(|place| (place, Err(CredentialsError::Damaged)));
                SavedLogins(logins.collect())
            }
        })
    }

    /// Replaces an earlier login in this place. If it fails, all logins are as before.
    pub fn save(
        &self,
        place: &Place,
        account: &str,
        credentials: &Credentials,
    ) -> Result<(), CredentialsError> {
        let login = SavedLogin {
            credentials: credentials.clone(),
            account: Some(account.to_owned()),
        };
        if !self.vault.has_one_entry() {
            return self.vault.save(&place.entry(), &json(&login));
        }
        let _lock = self.lock()?;
        let Ok(Value::Object(login)) = serde_json::to_value(login) else {
            unreachable!("a login is a JSON object");
        };
        let mut item = self.item_to_change(place)?;
        match place {
            Place::First => item.first = login,
            Place::Other(name) => {
                item.others.insert(name.clone(), login.into());
            }
        }
        self.vault.save(FIRST, &json(&item))
    }

    /// Also works if there is no login in this place.
    pub fn remove(&self, place: &Place) -> Result<(), CredentialsError> {
        if !self.vault.has_one_entry() {
            return self.vault.clear(&place.entry());
        }
        let _lock = self.lock()?;
        let mut item = self.item_to_change(place)?;
        let was_there = match place {
            Place::First => !mem::take(&mut item.first).is_empty(),
            Place::Other(name) => item.others.remove(name).is_some(),
        };
        if item.first.is_empty() && item.others.is_empty() {
            self.vault.clear(FIRST)
        } else if was_there {
            self.vault.save(FIRST, &json(&item))
        } else {
            Ok(())
        }
    }

    /// The entry with everything that other processes have saved until now. If only the first login can
    /// be in it, it is empty, because that one is about to go. Needs the lock.
    fn item_to_change(&self, place: &Place) -> Result<Item, CredentialsError> {
        // Not reading it saves a question of macOS, and logging out works even if the user does not
        // allow to read it.
        if *place == Place::First && !self.accounts.may_have_others() {
            return Ok(Item::default());
        }
        let json = self.vault.load(FIRST)?;
        // Nobody can read a damaged one any more.
        Ok(json.and_then(|json| parse(&json)).unwrap_or_default())
    }

    fn lock(&self) -> Result<File, CredentialsError> {
        let lock = || -> io::Result<File> {
            fs::create_dir_all(self.accounts.folder())?;
            let file = File::create(self.accounts.folder().join("logins.lock"))?;
            file.lock()?;
            Ok(file)
        };
        lock().map_err(CredentialsError::Lock)
    }
}

/// None if it is damaged. The reason could contain parts of the login.
fn parse<T: DeserializeOwned>(json: &[u8]) -> Option<T> {
    serde_json::from_slice(json).ok()
}

/// None is a damaged login. So is one for another account: it must never get into this database.
fn check(place: &Place, login: Option<SavedLogin>) -> Result<SavedLogin, CredentialsError> {
    login
        .filter(|login| match place {
            Place::First => true,
            Place::Other(owner) => login.account.as_ref() == Some(owner),
        })
        .ok_or(CredentialsError::Damaged)
}

fn json(value: &impl Serialize) -> Vec<u8> {
    serde_json::to_vec(value).expect("a login is valid JSON")
}
