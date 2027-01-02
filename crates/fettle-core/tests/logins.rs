//! Several saved logins, with made-up accounts and a vault in memory. Most tests run for both ways
//! of saving them: in one entry, as on a Mac, and in one for each.

use std::{sync::Barrier, thread};

use fettle_core::{
    credentials::{Credentials, CredentialsError},
    issue::Person,
    logins::{Logins, Place},
    store::{Owner, Store},
    sync::{SyncError, Syncer, account::log_out},
};
use jiff::civil::date;
use tempfile::TempDir;

use vault::{TestVault, logins};

mod vault;

const ME: &str = "me example.atlassian.net";
const SAM: &str = "sam example.atlassian.net";
const OTHER: &str = "me other.atlassian.net";

/// How Fettle 0.8.0 saves its only login.
mod old {
    use jiff::civil::Date;
    use serde::{Deserialize, Serialize};

    use super::TestVault;

    #[derive(Serialize, Deserialize)]
    pub struct Credentials {
        pub site: String,
        pub email: String,
        pub token: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        pub token_expires: Option<Date>,
    }

    /// `Err` means that it asks the user to log in again.
    pub fn load(vault: &TestVault) -> Result<Option<Credentials>, ()> {
        let entries = vault.entries.lock().unwrap();
        let json = entries.get("jira");
        json.map(|json| serde_json::from_slice(json).map_err(|_| ()))
            .transpose()
    }

    pub fn save(vault: &TestVault, token: &str) {
        let login = Credentials {
            site: "https://example.atlassian.net".into(),
            email: "me@example.com".into(),
            token: token.into(),
            token_expires: None,
        };
        let json = serde_json::to_vec(&login).unwrap();
        vault.entries.lock().unwrap().insert("jira".into(), json);
    }

    pub fn clear(vault: &TestVault) {
        vault.entries.lock().unwrap().remove("jira");
    }
}

/// A folder with databases and a vault.
struct Computer {
    folder: TempDir,
    vault: TestVault,
}

impl Computer {
    /// One with and one without separate entries, each with a database for these accounts.
    fn both(accounts: &[&str]) -> [Self; 2] {
        [true, false].map(|has_one_entry| {
            let computer = Self {
                folder: TempDir::new().unwrap(),
                vault: TestVault {
                    has_one_entry,
                    ..Default::default()
                },
            };
            for account in accounts {
                let (user, host) = account.split_once(' ').unwrap();
                let owner = Owner {
                    account: (*account).into(),
                    site: format!("https://{host}"),
                    user: Person {
                        id: user.into(),
                        name: user.into(),
                        picture: None,
                    },
                };
                computer.logins().accounts().add(&owner).unwrap();
            }
            computer
        })
    }

    fn logins(&self) -> Logins<TestVault> {
        logins(self.folder.path(), &self.vault)
    }

    fn save(&self, place: &Place, account: &str, token: &str) {
        let logins = self.logins();
        logins.save(place, account, &credentials(token)).unwrap();
    }

    fn save_all(&self) {
        self.save(&Place::First, ME, "a");
        self.save(&other(SAM), SAM, "b");
        self.save(&other(OTHER), OTHER, "c");
    }

    /// The tokens of the first login and of those of `SAM` and `OTHER`.
    fn tokens(&self) -> [Result<String, String>; 3] {
        let mut logins = self.logins().load().unwrap();
        [Place::First, other(SAM), other(OTHER)].map(|place| {
            let login = logins.take(&place).map_err(|error| error.to_string())?;
            Ok(login.credentials.token)
        })
    }

    fn change_entry(&self, entry: &str, change: impl FnOnce(&mut Vec<u8>)) {
        change(self.vault.entries.lock().unwrap().get_mut(entry).unwrap());
    }
}

fn other(account: &str) -> Place {
    Place::Other(account.into())
}

fn credentials(token: &str) -> Credentials {
    Credentials {
        site: "https://example.atlassian.net".into(),
        email: "me@example.com".into(),
        token: token.into(),
        token_expires: Some(date(2027, 12, 1)),
    }
}

fn found(token: &str) -> Result<String, String> {
    Ok(token.into())
}

fn missing() -> Result<String, String> {
    Err(CredentialsError::NotLoggedIn.to_string())
}

fn damaged() -> Result<String, String> {
    Err(CredentialsError::Damaged.to_string())
}

#[test]
fn each_login_is_saved_replaced_and_removed_alone() {
    for computer in Computer::both(&[ME, SAM, OTHER]) {
        assert_eq!(computer.tokens(), [missing(), missing(), missing()]);
        computer.save(&other(SAM), SAM, "b");
        assert_eq!(computer.tokens(), [missing(), found("b"), missing()]);
        // An older Fettle must not put this account into `fettle.db`.
        assert!(!matches!(old::load(&computer.vault), Ok(Some(_))));

        computer.save(&Place::First, ME, "a");
        computer.save(&other(OTHER), OTHER, "c");
        assert_eq!(computer.tokens(), [found("a"), found("b"), found("c")]);

        computer.save(&other(SAM), SAM, "b2");
        computer.save(&Place::First, ME, "a2");
        assert_eq!(computer.tokens(), [found("a2"), found("b2"), found("c")]);

        let logins = computer.logins();
        logins.remove(&other(SAM)).unwrap();
        logins.remove(&other(SAM)).unwrap();
        assert_eq!(computer.tokens(), [found("a2"), missing(), found("c")]);
        logins.remove(&Place::First).unwrap();
        assert_eq!(computer.tokens(), [missing(), missing(), found("c")]);
        logins.remove(&other(OTHER)).unwrap();
        assert!(computer.vault.entries.lock().unwrap().is_empty());
    }
}

#[test]
fn the_login_of_an_older_version_is_found_and_stays_as_it_is() {
    for computer in Computer::both(&[]) {
        old::save(&computer.vault, "a");
        let before = computer.vault.entries.lock().unwrap().clone();
        let database = computer.folder.path().join("fettle.db");
        let db = rusqlite::Connection::open(&database).unwrap();
        let old_database = include_str!("fixtures/fettle-0.8.0.sql");
        db.execute_batch(old_database).unwrap();
        drop(db);

        let (login, _) = Syncer::from_saved(&database, &computer.logins(), None)
            .ok()
            .unwrap();
        assert_eq!(login.token, "a");
        assert_eq!(login.token_expires, None);
        // Saving it again could be one more question of macOS after an update.
        assert_eq!(*computer.vault.entries.lock().unwrap(), before);
    }
}

#[test]
fn an_older_version_finds_the_first_login_and_can_replace_or_remove_it() {
    for computer in Computer::both(&[ME, SAM, OTHER]) {
        // Where the logins share one entry, an older version removes them all.
        let kept = |token| {
            if computer.vault.has_one_entry {
                missing()
            } else {
                found(token)
            }
        };
        computer.save_all();
        let login = old::load(&computer.vault).unwrap().unwrap();
        assert_eq!(login.site, "https://example.atlassian.net");
        assert_eq!(login.email, "me@example.com");
        assert_eq!(login.token, "a");
        assert_eq!(login.token_expires, Some(date(2027, 12, 1)));

        old::save(&computer.vault, "old");
        assert_eq!(computer.tokens(), [found("old"), kept("b"), kept("c")]);
        // The older version can have used another account.
        let first = computer.logins().load().unwrap().take(&Place::First);
        assert_eq!(first.ok().unwrap().account, None);

        computer.save_all();
        old::clear(&computer.vault);
        assert_eq!(computer.tokens(), [missing(), kept("b"), kept("c")]);

        computer.save_all();
        assert_eq!(computer.tokens(), [found("a"), found("b"), found("c")]);
        computer.logins().remove(&Place::First).unwrap();
        assert!(!matches!(old::load(&computer.vault), Ok(Some(_))));
        old::save(&computer.vault, "old");
        assert_eq!(computer.tokens(), [found("old"), kept("b"), kept("c")]);
    }
}

#[test]
fn a_damaged_login_only_affects_others_in_the_same_entry() {
    let [together, mut separate] = Computer::both(&[ME, SAM, OTHER]);
    for computer in [&together, &separate] {
        computer.save_all();
    }

    let sams = format!("jira {SAM}");
    separate.change_entry(&sams, |json| json.truncate(20));
    assert_eq!(separate.tokens(), [found("a"), damaged(), found("c")]);
    separate.change_entry("jira", Vec::clear);
    assert_eq!(separate.tokens(), [damaged(), damaged(), found("c")]);
    separate.save(&other(SAM), SAM, "b2");
    assert_eq!(separate.tokens(), [damaged(), found("b2"), found("c")]);
    separate.save(&other(SAM), OTHER, "c");
    assert_eq!(separate.tokens(), [damaged(), damaged(), found("c")]);
    separate.vault.unreadable = Some(sams);
    let [_, unreadable, readable] = separate.tokens();
    assert!(unreadable != damaged() && unreadable != missing());
    assert!(unreadable.is_err() && readable == found("c"));

    // Another version may save a login in a way that this one does not know.
    together.change_entry("jira", |json| {
        let mut item: serde_json::Value = serde_json::from_slice(json).unwrap();
        item["others"][SAM] = serde_json::json!({ "key": "b" });
        *json = serde_json::to_vec(&item).unwrap();
    });
    assert_eq!(together.tokens(), [found("a"), damaged(), found("c")]);
    together.save(&Place::First, ME, "a2");
    assert_eq!(together.tokens(), [found("a2"), damaged(), found("c")]);
    together.change_entry("jira", |json| {
        let mut item: serde_json::Value = serde_json::from_slice(json).unwrap();
        assert_eq!(item["others"][SAM], serde_json::json!({ "key": "b" }));
        item["others"] = serde_json::json!([]);
        *json = serde_json::to_vec(&item).unwrap();
    });
    assert_eq!(together.tokens(), [found("a2"), missing(), missing()]);
    together.change_entry("jira", |json| json.truncate(20));
    assert_eq!(together.tokens(), [damaged(), damaged(), damaged()]);
    together.save(&Place::First, ME, "a3");
    assert_eq!(together.tokens(), [found("a3"), missing(), missing()]);
}

#[test]
fn a_login_that_is_too_long_changes_nothing() {
    for mut computer in Computer::both(&[ME, SAM]) {
        computer.save(&Place::First, ME, "a");
        computer.save(&other(SAM), SAM, "b");
        computer.vault.room = Some(1000);
        let long = credentials(&"secret".repeat(200));
        for (place, account) in [(Place::First, ME), (other(SAM), SAM)] {
            let error = computer.logins().save(&place, account, &long);
            let message = error.unwrap_err().to_string();
            assert!(message.contains("no room for a login of this length"));
            assert!(!message.contains("secret"));
        }
        assert_eq!(computer.tokens(), [found("a"), found("b"), missing()]);
    }
}

#[test]
fn processes_that_save_at_the_same_time_keep_all_logins() {
    let names: Vec<String> = (0..8).map(|user| format!("user{user} site")).collect();
    let accounts: Vec<&str> = names.iter().map(String::as_str).collect();
    for computer in Computer::both(&accounts) {
        computer.save(&other(accounts[7]), accounts[7], "gone");
        let barrier = Barrier::new(accounts.len());
        thread::scope(|scope| {
            for (number, account) in accounts.iter().enumerate() {
                let (barrier, computer) = (&barrier, &computer);
                scope.spawn(move || {
                    barrier.wait();
                    match number {
                        0 => computer.save(&Place::First, account, account),
                        7 => computer.logins().remove(&other(account)).unwrap(),
                        _ => computer.save(&other(account), account, account),
                    }
                });
            }
        });
        let mut logins = computer.logins().load().unwrap();
        for (number, account) in accounts.iter().enumerate() {
            let place = match number {
                0 => Place::First,
                _ => other(account),
            };
            let token = logins
                .take(&place)
                .ok()
                .map(|login| login.credentials.token);
            assert_eq!(token.as_deref(), (number != 7).then_some(*account));
        }
    }
}

/// As before there were several: macOS could ask for the password of the Mac each time.
#[test]
fn a_single_login_is_replaced_and_removed_without_reading_it() {
    for mut computer in Computer::both(&[ME]) {
        computer.vault.unreadable = Some("jira".into());
        computer.save(&Place::First, ME, "a");
        computer.save(&Place::First, ME, "a2");
        let login = old::load(&computer.vault).unwrap().unwrap();
        assert_eq!(login.token, "a2");
        let mut store = Store::open(&computer.folder.path().join("fettle.db")).unwrap();
        log_out(&mut store, &computer.logins()).unwrap();
        assert!(computer.vault.entries.lock().unwrap().is_empty());
    }

    // With a second account, this would remove its login.
    let [mut computer, _] = Computer::both(&[ME, SAM]);
    computer.save(&other(SAM), SAM, "b");
    computer.vault.unreadable = Some("jira".into());
    assert!(computer.logins().remove(&Place::First).is_err());
    computer.vault.unreadable = None;
    assert_eq!(computer.tokens(), [missing(), found("b"), missing()]);
}

#[test]
fn the_sync_uses_the_login_for_its_database() {
    for computer in Computer::both(&[ME, SAM]) {
        computer.save(&Place::First, ME, "a");
        let logins = computer.logins();
        let load = |account: &str| {
            logins.accounts().show(account).unwrap();
            let database = logins.accounts().shown_database().unwrap();
            let (credentials, _) = Syncer::from_saved(&database, &logins, None)?;
            Ok::<_, SyncError>(credentials.token)
        };
        assert_eq!(load(ME).ok().unwrap(), "a");
        // Never the one of another account.
        assert!(matches!(
            load(SAM).err(),
            Some(SyncError::Credentials(CredentialsError::NotLoggedIn))
        ));
        computer.save(&other(SAM), SAM, "b");
        assert_eq!(load(SAM).ok().unwrap(), "b");

        let sams = logins.accounts().database(SAM).unwrap();
        log_out(&mut Store::open(&sams).unwrap(), &logins).unwrap();
        assert_eq!(computer.tokens(), [found("a"), missing(), missing()]);
    }
}
