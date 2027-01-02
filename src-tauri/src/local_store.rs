//! The saved data for the commands. They only get it for the account that they name.

use std::{
    collections::HashMap,
    panic::{AssertUnwindSafe, catch_unwind},
    path::PathBuf,
    sync::{Arc, Mutex, PoisonError},
};

use fettle_core::{
    log,
    store::{Store, StoreError, SyncState},
};

use crate::UNEXPECTED;

/// Says where the database of an account is. Without a name, it is the one that is in use.
type Find = dyn Fn(&str) -> Result<PathBuf, StoreError> + Send + Sync;

/// Opened on first use, so that the window can show why it failed. The next query tries again.
type Database = Arc<Mutex<Option<Store>>>;

/// The databases of the accounts. Each has its own lock, so that none waits for another.
pub struct LocalStore {
    find: Box<Find>,
    /// By account. It stays when the user leaves one, for what they have just made with it.
    places: Mutex<HashMap<String, PathBuf>>,
    /// Accounts that were switched in the same database share it.
    databases: Mutex<HashMap<PathBuf, Database>>,
}

impl LocalStore {
    pub fn new(find: impl Fn(&str) -> Result<PathBuf, StoreError> + Send + Sync + 'static) -> Self {
        Self {
            find: Box::new(find),
            places: Mutex::default(),
            databases: Mutex::default(),
        }
    }

    /// Whose data is in the database that is in use. Nothing else is there without saying for which
    /// account.
    pub fn state(&self) -> Result<Option<SyncState>, String> {
        self.with("", |store| store.sync_state())
    }

    /// Whether the user still uses this account. Fails when its database does, which says nothing
    /// about that.
    pub fn is_in_use(&self, account: &str) -> Result<bool, String> {
        self.with(account, |store| {
            let state = store.sync_state()?;
            Ok(state.is_some_and(|state| state.account == account))
        })
    }

    /// Reads what is saved for this account. Fails when that is another one by now.
    pub fn read<T>(
        &self,
        account: &str,
        queries: impl FnOnce(&Store) -> Result<T, StoreError>,
    ) -> Result<T, String> {
        self.with(account, |store| store.read_for(account, queries))
    }

    /// Changes what is saved for this account, or nothing when that is another one by now.
    pub fn write<T>(
        &self,
        account: &str,
        queries: impl FnOnce(&mut Store) -> Result<T, StoreError>,
    ) -> Result<T, String> {
        self.with(account, |store| store.write_for(account, queries))
    }

    /// For what the user has made with this account, like their drafts. It stays saved for it, also
    /// when another one is there by now. That is why the query has to name the account itself.
    pub fn own<T>(
        &self,
        account: &str,
        query: impl FnOnce(&mut Store, &str) -> Result<T, StoreError>,
    ) -> Result<T, String> {
        self.with(account, |store| query(store, account))
    }

    /// Only for the others. A command has to say whose data it wants.
    fn with<T>(
        &self,
        account: &str,
        query: impl FnOnce(&mut Store) -> Result<T, StoreError>,
    ) -> Result<T, String> {
        let work = || {
            let path = self.place(account)?;
            let database = {
                let mut databases = self.databases.lock().expect("nothing panics with it");
                databases.entry(path.clone()).or_default().clone()
            };
            // After a panic, the store still works. An open transaction is rolled back.
            let mut slot = database.lock().unwrap_or_else(PoisonError::into_inner);
            let store = match &mut *slot {
                Some(store) => store,
                empty => empty.insert(Store::open(&path)?),
            };
            query(store)
        };
        match catch_unwind(AssertUnwindSafe(work)) {
            Ok(result) => result
                .inspect_err(|error| log::failed("A query", error))
                .map_err(|error| error.to_string()),
            Err(_) => Err(UNEXPECTED.to_owned()),
        }
    }

    /// This can read files, which the other accounts must not wait for.
    fn place(&self, account: &str) -> Result<PathBuf, StoreError> {
        // Another one can be in use by now.
        if account.is_empty() {
            return (self.find)(account);
        }
        let places = || self.places.lock().expect("nothing panics with it");
        if let Some(path) = places().get(account) {
            return Ok(path.clone());
        }
        let path = (self.find)(account)?;
        Ok(places().entry(account.to_owned()).or_insert(path).clone())
    }
}

/// One database for every account.
#[cfg(test)]
impl From<Store> for LocalStore {
    fn from(store: Store) -> Self {
        let database = Arc::new(Mutex::new(Some(store)));
        Self {
            databases: Mutex::new([(PathBuf::new(), database)].into()),
            ..Self::new(|_| Ok(PathBuf::new()))
        }
    }
}

#[cfg(test)]
mod tests {
    use std::{fs, path::Path, sync::mpsc, thread, time::Duration};

    use fettle_core::{
        accounts::Accounts,
        issue::{Fields, Issue, IssueDetails, Person, Status, StatusCategory},
        store::{Owner, Update},
    };
    use serde_json::{Value, json};
    use tempfile::TempDir;

    use super::*;

    /// The same user on two sites, which can use the same IDs.
    const TEA: &str = "me tea.atlassian.net";
    const COFFEE: &str = "me coffee.atlassian.net";

    fn accounts(folder: &Path) -> Accounts {
        Accounts::new(folder, "fettle", "accounts")
    }

    /// Like the app after a start.
    fn local_store(folder: &TempDir) -> LocalStore {
        let accounts = accounts(folder.path());
        LocalStore::new(move |account| match account {
            "" => accounts.shown_database(),
            name => accounts.database(name),
        })
    }

    fn state(account: &str) -> SyncState {
        let (user, host) = account.split_once(' ').unwrap();
        SyncState {
            account: account.into(),
            site: format!("https://{host}"),
            user: Person {
                id: user.into(),
                name: "Me".into(),
                picture: None,
            },
            synced: Default::default(),
            fully_synced: Default::default(),
        }
    }

    fn issue(summary: &str) -> IssueDetails {
        IssueDetails {
            issue: Issue {
                id: "1".into(),
                key: "DEMO-1".into(),
                summary: summary.into(),
                status: Status {
                    id: "1".into(),
                    name: "To Do".into(),
                    category: StatusCategory::ToDo,
                },
                priority: None,
                assignee: None,
                updated: Default::default(),
                is_mine: true,
                in_sprint: false,
                is_flagged: false,
                impediment: None,
                fields: Fields::default(),
                is_complete: true,
            },
            details_from: None,
            description: None,
            transitions: None,
            resolution: None,
            comments: Vec::new(),
            comment_count: 0,
            content: None,
            tabs: None,
            own_comments: Default::default(),
        }
    }

    /// Like a sync with the login of this account. Its only issue has the same ID on every site.
    fn use_database(path: &Path, account: &str) {
        let update = Update {
            issues: vec![issue(account)],
            mine: vec!["1".into()],
            in_sprint: Vec::new(),
            state: state(account),
        };
        Store::open(path).unwrap().apply(&update).unwrap();
    }

    /// Two accounts with a database each.
    fn two_accounts() -> TempDir {
        let folder = tempfile::tempdir().unwrap();
        for account in [TEA, COFFEE] {
            let owner = Owner::from(state(account));
            let database = accounts(folder.path()).add(&owner).unwrap();
            use_database(&database, account);
        }
        folder
    }

    fn files(folder: &TempDir) -> Vec<String> {
        let files = fs::read_dir(folder.path()).unwrap();
        let names = files.map(|file| file.unwrap().file_name().into_string().unwrap());
        let mut databases: Vec<_> = names.filter(|name| name.ends_with(".db")).collect();
        databases.sort();
        databases
    }

    fn save(store: &LocalStore, account: &str, dashboards: &Value) -> Result<(), String> {
        store.own(account, |store, account| {
            store.save_dashboards(account, dashboards)
        })
    }

    fn dashboards(store: &LocalStore, account: &str) -> Result<Option<Value>, String> {
        store.read(account, |store| store.dashboards())
    }

    #[test]
    fn two_accounts_can_have_the_same_issue_ids() {
        let folder = two_accounts();
        let store = local_store(&folder);
        let summary = |account| {
            let issue = store.read(account, |store| store.issue("1")).unwrap();
            issue.unwrap().issue.summary
        };
        assert_eq!([TEA, COFFEE].map(summary), [TEA, COFFEE]);

        let changed = [issue("Green tea")];
        store
            .write(TEA, |store| store.save_issues(&changed))
            .unwrap();
        assert_eq!([TEA, COFFEE].map(summary), ["Green tea", COFFEE]);

        save(&store, COFFEE, &json!(["Espresso"])).unwrap();
        assert_eq!(dashboards(&store, TEA), Ok(None));
        assert_eq!(dashboards(&store, COFFEE), Ok(Some(json!(["Espresso"]))));
    }

    #[test]
    fn knows_which_database_is_in_use_now() {
        let folder = two_accounts();
        let store = local_store(&folder);
        for account in [TEA, COFFEE] {
            accounts(folder.path()).show(account).unwrap();
            assert_eq!(store.state(), Ok(Some(state(account))));
        }
    }

    #[test]
    fn an_account_that_is_not_in_the_list_gets_no_database() {
        let folder = two_accounts();
        let store = local_store(&folder);
        let before = files(&folder);

        let unknown = Err(StoreError::UnknownAccount.to_string());
        let account = "sam tea.atlassian.net";
        assert_eq!(dashboards(&store, account), unknown);
        assert_eq!(save(&store, account, &json!([])).map(|()| None), unknown);
        assert_eq!(files(&folder), before);

        // It is there as soon as it has logged in.
        let owner = Owner::from(state(account));
        let database = accounts(folder.path()).add(&owner).unwrap();
        use_database(&database, account);
        assert_eq!(dashboards(&store, account), Ok(None));
    }

    #[test]
    fn a_slow_query_does_not_hold_up_the_other_account() {
        let folder = two_accounts();
        let store = &local_store(&folder);
        let (started, has_started) = mpsc::channel();
        let (answered, has_answered) = mpsc::channel();
        let slow = move |_: &Store| {
            started.send(()).unwrap();
            Ok(has_answered.recv_timeout(Duration::from_secs(20)))
        };
        thread::scope(|scope| {
            let slow = scope.spawn(move || store.read(TEA, slow));
            has_started.recv().unwrap();
            assert_eq!(dashboards(store, COFFEE), Ok(None));
            save(store, COFFEE, &json!([])).unwrap();
            // Too late when they have waited for the slow query.
            let _ = answered.send(());
            assert_eq!(slow.join().unwrap(), Ok(Ok(())));
        });
    }

    #[test]
    fn a_query_that_panics_does_not_stop_the_next_ones() {
        let folder = two_accounts();
        let store = local_store(&folder);
        let fail = || store.write(TEA, |_| -> Result<(), _> { panic!("a query fails") });
        assert_eq!(fail(), Err(UNEXPECTED.to_owned()));
        for account in [COFFEE, TEA] {
            save(&store, account, &json!([account])).unwrap();
            assert_eq!(dashboards(&store, account), Ok(Some(json!([account]))));
        }
    }

    #[test]
    fn a_database_that_cannot_be_opened_does_not_stop_the_other_one() {
        let folder = two_accounts();
        let path = accounts(folder.path()).database(COFFEE).unwrap();
        let content = fs::read(&path).unwrap();
        fs::write(&path, "This is not a database.".repeat(100)).unwrap();

        let store = local_store(&folder);
        let error = dashboards(&store, COFFEE).unwrap_err();
        assert!(error.starts_with("The local database could not be used"));
        assert_eq!(dashboards(&store, TEA), Ok(None));

        // The next query tries again.
        fs::write(&path, content).unwrap();
        assert_eq!(dashboards(&store, COFFEE), Ok(None));
    }

    #[test]
    fn an_account_that_was_switched_in_its_database_still_gets_its_late_work() {
        let folder = tempfile::tempdir().unwrap();
        let path = folder.path().join("fettle.db");
        let store = local_store(&folder);
        // Before the first login, the account is empty.
        store.read("", |_| Ok(())).unwrap();
        assert_eq!(store.state(), Ok(None));

        use_database(&path, TEA);
        assert_eq!(store.state(), Ok(Some(state(TEA))));
        assert_eq!(store.is_in_use(TEA), Ok(true));

        use_database(&path, COFFEE);
        assert_eq!(store.state(), Ok(Some(state(COFFEE))));
        assert_eq!(store.is_in_use(TEA), Ok(false));
        let left = Err(StoreError::OtherAccount.to_string());
        assert_eq!(dashboards(&store, TEA), left);
        save(&store, TEA, &json!(["Late"])).unwrap();
        assert_eq!(dashboards(&store, COFFEE), Ok(None));

        use_database(&path, TEA);
        assert_eq!(dashboards(&store, TEA), Ok(Some(json!(["Late"]))));
        assert_eq!(files(&folder), ["fettle.db"]);
    }
}
