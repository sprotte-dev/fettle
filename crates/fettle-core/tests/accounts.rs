//! The list of accounts next to their databases, with made-up accounts in a temporary folder.

use std::{
    collections::{BTreeMap, BTreeSet},
    fs::{self, File},
    path::Path,
    sync::Barrier,
    thread,
};

use fettle_core::{
    accounts::{AccountList, Accounts},
    credentials::{Credentials, CredentialsError, Vault},
    issue::Person,
    store::{Owner, Store, StoreError, SyncState, Update},
    sync::{SyncError, Syncer, account::log_out},
};
use jiff::Timestamp;
use rusqlite::{Connection, types::Value};
use tempfile::TempDir;

/// Made by the code of Fettle 0.8.0, which does not know the list.
const OLD_DATABASE: &str = include_str!("fixtures/fettle-0.8.0.sql");
/// The account in it, and the one that has left unsent work there.
const SAM: &str = "sam example.atlassian.net";
const ME: &str = "me example.atlassian.net";

struct NoLogin;

impl Vault for NoLogin {
    fn load(&self) -> Result<Option<Credentials>, CredentialsError> {
        Ok(None)
    }

    fn save(&self, _: &Credentials) -> Result<(), CredentialsError> {
        Ok(())
    }

    fn clear(&self) -> Result<(), CredentialsError> {
        Ok(())
    }
}

fn accounts(folder: &TempDir) -> Accounts {
    Accounts::new(folder.path(), "fettle", "accounts")
}

fn owner(name: &str) -> Owner {
    let (user, host) = name.split_once(' ').unwrap();
    Owner {
        account: name.into(),
        site: format!("https://{host}"),
        user: Person {
            id: user.into(),
            name: format!("{user} Potter"),
            picture: None,
        },
    }
}

/// Like a sync with the login of this account, also by an older Fettle.
fn use_database(path: &Path, name: &str) {
    let Owner {
        account,
        site,
        user,
    } = owner(name);
    let state = SyncState {
        account,
        site,
        user,
        synced: Timestamp::UNIX_EPOCH,
        fully_synced: Timestamp::UNIX_EPOCH,
    };
    let update = Update {
        issues: Vec::new(),
        mine: Vec::new(),
        in_sprint: Vec::new(),
        state,
    };
    Store::open(path).unwrap().apply(&update).unwrap();
}

fn leave_database(path: &Path) {
    log_out(&mut Store::open(path).unwrap(), &NoLogin).unwrap();
}

fn log_in(accounts: &Accounts, name: &str) {
    let path = accounts.add(&owner(name)).unwrap();
    use_database(&path, name);
}

/// Every account with its database and whether it is logged in.
fn entries(list: &AccountList) -> Vec<(&str, &str, bool)> {
    let accounts = list.accounts.iter();
    accounts
        .map(|account| {
            let name = account.name.as_str();
            (name, account.database.as_str(), account.is_logged_in)
        })
        .collect()
}

fn saved_list(folder: &TempDir) -> AccountList {
    let json = fs::read(folder.path().join("accounts.json")).unwrap();
    serde_json::from_slice(&json).unwrap()
}

/// All rows of all tables, how the tables are made, and the version.
fn content(path: &Path) -> BTreeMap<String, Vec<Vec<Value>>> {
    let db = Connection::open(path).unwrap();
    let rows = |sql: &str| -> Vec<Vec<Value>> {
        let mut query = db.prepare(sql).unwrap();
        let columns = query.column_count();
        let rows = query.query_map([], |row| {
            (0..columns).map(|column| row.get(column)).collect()
        });
        rows.unwrap().collect::<Result<_, _>>().unwrap()
    };
    let mut content = BTreeMap::from([
        ("version".into(), rows("PRAGMA user_version")),
        (
            "schema".into(),
            rows("SELECT name, sql FROM sqlite_schema ORDER BY name"),
        ),
    ]);
    for table in rows("SELECT name FROM sqlite_schema WHERE type = 'table'") {
        let [Value::Text(table)] = &table[..] else {
            panic!("a table has a name");
        };
        content.insert(table.clone(), rows(&format!("SELECT * FROM {table}")));
    }
    content
}

#[test]
fn the_first_start_after_the_update_only_adds_the_list() {
    let folder = TempDir::new().unwrap();
    let path = folder.path().join("fettle.db");
    Connection::open(&path)
        .unwrap()
        .execute_batch(OLD_DATABASE)
        .unwrap();
    let before = content(&path);
    assert_eq!(before["changes"].len(), 4);

    // The second start already has the list.
    for _ in 0..2 {
        assert_eq!(accounts(&folder).shown_database().unwrap(), path);
        assert_eq!(content(&path), before);
    }

    let list = saved_list(&folder);
    assert_eq!(entries(&list), [(SAM, "fettle.db", true)]);
    assert_eq!(list.last_shown.as_deref(), Some(SAM));
    let sam = list.find(SAM).unwrap();
    assert_eq!(sam.site, "https://example.atlassian.net");
    assert_eq!(sam.user.name, "Sam Potter");
    assert!(matches!(
        accounts(&folder).database(ME),
        Err(StoreError::UnknownAccount)
    ));
}

#[test]
fn nothing_is_written_before_the_first_login() {
    let folder = TempDir::new().unwrap();
    let new = Accounts::new(&folder.path().join("new"), "fettle", "accounts");
    assert_eq!(new.shown_database().unwrap(), new.first_database());
    assert_eq!(new.read().unwrap(), AccountList::default());
    assert!(!folder.path().join("new").exists());

    assert_eq!(new.add(&owner(ME)).unwrap(), new.first_database());
    assert_eq!(entries(&new.read().unwrap()), [(ME, "fettle.db", false)]);
}

#[test]
fn one_login_always_has_the_first_database() {
    let folder = TempDir::new().unwrap();
    let accounts = accounts(&folder);
    let first = accounts.first_database();

    use_database(&first, ME);
    assert_eq!(accounts.shown_database().unwrap(), first);
    leave_database(&first);
    assert_eq!(accounts.shown_database().unwrap(), first);
    assert_eq!(entries(&saved_list(&folder)), [(ME, "fettle.db", false)]);

    // Fettle still switches the account of the database, like every version before.
    use_database(&first, SAM);
    assert_eq!(accounts.shown_database().unwrap(), first);
    let list = saved_list(&folder);
    assert_eq!(entries(&list), [(SAM, "fettle.db", true)]);
    assert_eq!(list.last_shown.as_deref(), Some(SAM));
}

#[test]
fn a_lost_or_damaged_list_is_made_again_from_the_databases() {
    let folder = TempDir::new().unwrap();
    let accounts = accounts(&folder);
    log_in(&accounts, ME);
    log_in(&accounts, SAM);
    let other = "me other.atlassian.net";
    log_in(&accounts, other);
    leave_database(&accounts.database(SAM).unwrap());
    let all = [
        (ME, "fettle.db", true),
        (SAM, "fettle-2.db", false),
        (other, "fettle-3.db", true),
    ];
    assert_eq!(entries(&accounts.read().unwrap()), all);
    // Neither copies nor what a crash has left count.
    let copy = folder.path().join("fettle-2.before-update.db");
    fs::copy(folder.path().join("fettle-3.db"), copy).unwrap();
    File::create(folder.path().join("fettle-4.db")).unwrap();

    let path = folder.path().join("accounts.json");
    let complete = fs::read_to_string(&path).unwrap();
    fs::remove_file(&path).unwrap();
    for damaged in [None, Some(""), Some("{}"), Some(&complete[..100])] {
        if let Some(damaged) = damaged {
            fs::write(&path, damaged).unwrap();
        }
        assert_eq!(entries(&accounts.read().unwrap()), all);
        assert_eq!(fs::read_to_string(&path).unwrap(), complete);
    }
}

#[test]
fn the_account_that_was_shown_last_stays_until_it_is_gone() {
    let folder = TempDir::new().unwrap();
    let accounts = accounts(&folder);
    log_in(&accounts, ME);
    log_in(&accounts, SAM);
    assert_eq!(
        accounts.shown_database().unwrap(),
        accounts.first_database()
    );

    accounts.show(SAM).unwrap();
    let second = folder.path().join("fettle-2.db");
    assert_eq!(accounts.shown_database().unwrap(), second);
    assert!(matches!(
        accounts.show("nobody"),
        Err(StoreError::UnknownAccount)
    ));
    // Whoever still waits to sync the other one has to start again.
    let waited = Syncer::from_saved(&accounts.first_database(), &accounts);
    assert!(matches!(waited.err(), Some(SyncError::LoginChanged)));

    fs::remove_file(second).unwrap();
    assert_eq!(
        accounts.shown_database().unwrap(),
        accounts.first_database()
    );
}

#[test]
fn an_older_version_can_give_the_first_database_to_another_account() {
    let folder = TempDir::new().unwrap();
    let accounts = accounts(&folder);
    let first = accounts.first_database();
    log_in(&accounts, ME);
    log_in(&accounts, SAM);

    // Sam has a database, so the first one is in the wrong hands and nobody may use it.
    use_database(&first, SAM);
    let list = accounts.read().unwrap();
    let wrong = [(ME, "fettle.db", false), (SAM, "fettle-2.db", true)];
    assert_eq!(entries(&list), wrong);
    let taken: Vec<_> = list.accounts.iter().map(|known| known.is_taken).collect();
    assert_eq!(taken, [true, false]);
    for result in [accounts.database(ME), accounts.shown_database()] {
        assert!(matches!(result, Err(StoreError::TakenDatabase)));
    }
    assert_eq!(
        accounts.database(SAM).unwrap(),
        folder.path().join("fettle-2.db")
    );
    // Also without the list.
    fs::remove_file(folder.path().join("accounts.json")).unwrap();
    let list = accounts.read().unwrap();
    assert_eq!(entries(&list), [(SAM, "fettle-2.db", true)]);
    // A wrong list, made while Sam's database cannot be read, does not stay.
    fs::remove_file(folder.path().join("accounts.json")).unwrap();
    let second = folder.path().join("fettle-2.db");
    let good = fs::read(&second).unwrap();
    fs::write(&second, "not a database").unwrap();
    assert_eq!(
        entries(&accounts.read().unwrap()),
        [(SAM, "fettle.db", true)]
    );
    fs::write(&second, good).unwrap();
    assert_eq!(accounts.read().unwrap(), list);
    let new = "me other.atlassian.net";
    assert_eq!(
        accounts.add(&owner(new)).unwrap(),
        folder.path().join("fettle-3.db")
    );

    // An account without a database keeps the one it got.
    use_database(&first, ME);
    assert_eq!(accounts.database(ME).unwrap(), first);
}

#[test]
fn a_number_is_free_only_without_any_file() {
    let folder = TempDir::new().unwrap();
    let accounts = accounts(&folder);
    log_in(&accounts, ME);
    for file in [
        "fettle-2.lock",
        "fettle-3.before-update.db",
        "fettle-5.db-wal",
    ] {
        File::create(folder.path().join(file)).unwrap();
    }

    log_in(&accounts, SAM);
    log_in(&accounts, "me other.atlassian.net");

    let list = accounts.read().unwrap();
    let files: Vec<_> = entries(&list).into_iter().map(|entry| entry.1).collect();
    assert_eq!(files, ["fettle.db", "fettle-4.db", "fettle-6.db"]);
}

#[test]
fn a_database_that_cannot_be_read_does_not_affect_the_others() {
    let folder = TempDir::new().unwrap();
    let accounts = accounts(&folder);
    log_in(&accounts, ME);
    log_in(&accounts, SAM);
    let all = [(ME, "fettle.db", true), (SAM, "fettle-2.db", true)];
    let second = accounts.database(SAM).unwrap();
    let good = fs::read(&second).unwrap();

    fs::write(&second, "not a database").unwrap();
    assert_eq!(entries(&accounts.read().unwrap()), all);
    assert!(Store::open(&accounts.database(ME).unwrap()).is_ok());
    assert!(Store::open(&accounts.database(SAM).unwrap()).is_err());

    fs::write(&second, good).unwrap();
    let first = accounts.first_database();
    let db = Connection::open(&first).unwrap();
    db.pragma_update(None, "user_version", 1000).unwrap();
    assert_eq!(entries(&accounts.read().unwrap()), all);
    assert!(Store::open(&accounts.database(SAM).unwrap()).is_ok());
    let too_new = Store::open(&accounts.database(ME).unwrap());
    assert!(matches!(too_new, Err(StoreError::TooNew)));
    log_in(&accounts, "me other.atlassian.net");
}

#[test]
fn one_login_does_not_need_a_readable_list() {
    let folder = TempDir::new().unwrap();
    let accounts = accounts(&folder);
    log_in(&accounts, ME);
    let list = folder.path().join("accounts.json");
    fs::remove_file(&list).unwrap();
    fs::create_dir(&list).unwrap();
    assert_eq!(
        accounts.shown_database().unwrap(),
        accounts.first_database()
    );

    fs::remove_dir(&list).unwrap();
    log_in(&accounts, SAM);
    fs::remove_file(&list).unwrap();
    fs::create_dir(&list).unwrap();
    assert!(matches!(accounts.read(), Err(StoreError::List(_))));
}

#[test]
fn the_list_contains_no_email_address() {
    let folder = TempDir::new().unwrap();
    let accounts = accounts(&folder);
    let name_of = |name: &str, account: &str| {
        let mut owner = owner(account);
        owner.user.name = name.into();
        accounts.add(&owner).unwrap();
        let list = saved_list(&folder);
        list.find(account).unwrap().user.name.clone()
    };
    assert_eq!(name_of("sam@example.com", SAM), "sam");
    assert_eq!(name_of("Mia @ Tea Ltd", ME), "Mia @ Tea Ltd");
}

#[test]
fn many_logins_at_once_all_get_a_database_while_a_sync_is_running() {
    let folder = TempDir::new().unwrap();
    let accounts = accounts(&folder);
    use_database(&accounts.first_database(), ME);
    let sync = File::create(folder.path().join("fettle.lock")).unwrap();
    sync.lock().unwrap();

    const LOGINS: usize = 8;
    let start = Barrier::new(LOGINS);
    thread::scope(|scope| {
        for number in 0..LOGINS {
            let (accounts, start) = (&accounts, &start);
            // Two at a time are the same account.
            let name = format!("sam site-{}.atlassian.net", number / 2);
            scope.spawn(move || {
                start.wait();
                log_in(accounts, &name);
            });
        }
    });

    let list = accounts.read().unwrap();
    assert_eq!(saved_list(&folder), list);
    let files: BTreeSet<_> = entries(&list).into_iter().map(|entry| entry.1).collect();
    let expected = ["fettle.db", "fettle-2.db", "fettle-3.db", "fettle-4.db"];
    assert_eq!(
        files,
        BTreeSet::from_iter([&expected[..], &["fettle-5.db"]].concat())
    );
    assert_eq!(list.accounts.len(), files.len());
}

#[test]
fn the_demo_has_a_list_of_its_own_in_the_same_folder() {
    let folder = TempDir::new().unwrap();
    let real = accounts(&folder);
    log_in(&real, ME);
    log_in(&real, SAM);
    let before = fs::read(folder.path().join("accounts.json")).unwrap();

    let demo = Accounts::new(folder.path(), "demo", "demo-accounts");
    log_in(&demo, "demo example.atlassian.net");
    log_in(&demo, SAM);

    let list = demo.read().unwrap();
    let files: Vec<_> = entries(&list).into_iter().map(|entry| entry.1).collect();
    assert_eq!(files, ["demo.db", "demo-2.db"]);
    let after = fs::read(folder.path().join("accounts.json")).unwrap();
    assert_eq!(after, before);
    assert_eq!(real.read().unwrap().accounts.len(), 2);
}
