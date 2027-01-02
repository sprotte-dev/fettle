//! Which accounts Fettle knows, and which database belongs to whom.
//!
//! The first account has `fettle.db`, every other one a numbered file next to it. The databases say
//! themselves whose they are, so the list in `accounts.json` can always be made again. Only two
//! things are nowhere else: whose `fettle.db` is after logging out, and which account was shown
//! last. An older Fettle does not know the list and only ever uses `fettle.db`.

use std::{
    fs::{self, File},
    io::{self, Write as _},
    path::{Path, PathBuf},
};

use serde::{Deserialize, Serialize};

use crate::{
    issue::Person,
    log,
    store::{Claims, Owner, Store, StoreError, read_claims},
};

/// The databases in one folder and the list of their accounts.
#[derive(Clone)]
pub struct Accounts {
    folder: PathBuf,
    /// What the names of all databases begin with.
    database: &'static str,
    /// What the names of the list and its lock begin with.
    list: &'static str,
}

/// It never contains an email address or a token.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AccountList {
    /// The one with `fettle.db` comes first.
    pub accounts: Vec<Account>,
    /// The name of an account in the list. None only if the list is empty.
    pub last_shown: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Account {
    /// The ID of the user and the site, as in `SyncState`.
    pub name: String,
    /// The address of the Jira site.
    pub site: String,
    pub user: Person,
    /// The name of the database file.
    pub database: String,
    pub is_logged_in: bool,
    /// An older Fettle has put another account into the database, which has one of its own. Nothing
    /// may be sent from it then.
    pub is_taken: bool,
}

impl Account {
    /// `in_use` is the account whose issues are in the database.
    fn new(owner: Owner, database: &str, in_use: Option<&Owner>) -> Self {
        let current = in_use.filter(|user| user.account == owner.account);
        let is_logged_in = current.is_some();
        // The name of the user can change.
        let owner = current.cloned().unwrap_or(owner);
        let user = Person {
            name: without_email(&owner.user.name),
            ..owner.user
        };
        Self {
            name: owner.account,
            site: owner.site,
            user,
            database: database.to_owned(),
            is_logged_in,
            is_taken: in_use.is_some() && !is_logged_in,
        }
    }
}

impl AccountList {
    pub fn find(&self, name: &str) -> Option<&Account> {
        self.accounts.iter().find(|account| account.name == name)
    }

    fn with_database(&self, file: &str) -> Option<&Account> {
        let mut accounts = self.accounts.iter();
        accounts.find(|account| account.database == file)
    }
}

impl Accounts {
    pub fn new(folder: &Path, database: &'static str, list: &'static str) -> Self {
        Self {
            folder: folder.to_owned(),
            database,
            list,
        }
    }

    /// The database that every Fettle knows, also one without this list.
    pub fn first_database(&self) -> PathBuf {
        self.folder.join(self.first())
    }

    /// The database of the account that was shown last. Before the first login, this is the first
    /// one.
    pub fn shown_database(&self) -> Result<PathBuf, StoreError> {
        let list = self.read()?;
        match &list.last_shown {
            Some(name) => self.path_in(&list, name),
            None => Ok(self.first_database()),
        }
    }

    /// The database of this account. It fails for an account that is not in the list, and while
    /// another one has taken its database.
    pub fn database(&self, name: &str) -> Result<PathBuf, StoreError> {
        self.path_in(&self.read()?, name)
    }

    /// The list as the databases are now. If that is not what the file says, this also corrects the
    /// file.
    pub fn read(&self) -> Result<AccountList, StoreError> {
        let saved = match self.saved() {
            Ok(saved) => saved,
            Err(error) => {
                let list = self.compare(None)?;
                // There is no second database that the file could know more about.
                let has_one = list.accounts.iter().all(|known| self.is_first(known));
                return if has_one { Ok(list) } else { Err(error) };
            }
        };
        let list = self.compare(saved.as_ref())?;
        if saved.as_ref() == Some(&list) {
            return Ok(list);
        }
        // Fettle also works without the file, for example while the disk is full.
        self.change(|_| Ok(())).or_else(|error| {
            log::failed("Saving the list of accounts", &error);
            Ok(list)
        })
    }

    /// The database for an account that is about to log in. It gets a new one if it has none and
    /// `fettle.db` belongs to somebody else.
    pub fn add(&self, owner: &Owner) -> Result<PathBuf, StoreError> {
        let list = self.change(|list| {
            if list.find(&owner.account).is_some() {
                return Ok(());
            }
            let first = self.first();
            let is_free = list.with_database(&first).is_none()
                && read_claims(&self.first_database())?
                    .is_none_or(|claims| claims.in_use.is_none());
            if is_free {
                let account = Account::new(owner.clone(), &first, None);
                list.accounts.push(account);
            } else {
                self.create(owner)?;
            }
            *list = self.compare(Some(list))?;
            Ok(())
        })?;
        self.path_in(&list, &owner.account)
    }

    /// Remembers that the window shows this account now.
    pub fn show(&self, name: &str) -> Result<(), StoreError> {
        self.change(|list| {
            let account = list.find(name).ok_or(StoreError::UnknownAccount)?;
            list.last_shown = Some(account.name.clone());
            Ok(())
        })?;
        Ok(())
    }

    pub(crate) fn folder(&self) -> &Path {
        &self.folder
    }

    /// Whether this account has the database that every Fettle knows.
    pub(crate) fn is_first(&self, account: &Account) -> bool {
        account.database == self.first()
    }

    pub(crate) fn has_numbered(&self, name: &str) -> Result<bool, StoreError> {
        let list = self.read()?;
        Ok(list
            .find(name)
            .is_some_and(|account| !self.is_first(account)))
    }

    /// Whether there can be an account with a numbered database. Only looks for the files, which are
    /// there before anybody logs in to one. When in doubt, there is one.
    pub(crate) fn may_have_others(&self) -> bool {
        !matches!(self.numbered_files(), Ok(files) if files.is_empty())
    }

    fn first(&self) -> String {
        format!("{}.db", self.database)
    }

    fn path_in(&self, list: &AccountList, name: &str) -> Result<PathBuf, StoreError> {
        let account = list.find(name).ok_or(StoreError::UnknownAccount)?;
        if account.is_taken {
            return Err(StoreError::TakenDatabase);
        }
        Ok(self.folder.join(&account.database))
    }

    /// The only way to change the file. Everything that other processes have done until now is in
    /// the list that `change` gets. The lock is never held while waiting for a sync, for Jira, for
    /// the Keychain or for the lock of the logins.
    fn change(
        &self,
        change: impl FnOnce(&mut AccountList) -> Result<(), StoreError>,
    ) -> Result<AccountList, StoreError> {
        fs::create_dir_all(&self.folder)?;
        let lock = File::create(self.folder.join(format!("{}.lock", self.list)));
        let lock = lock.map_err(StoreError::List)?;
        lock.lock().map_err(StoreError::List)?;
        let saved = self.saved()?;
        let mut list = self.compare(saved.as_ref())?;
        change(&mut list)?;
        if saved.as_ref() != Some(&list) {
            self.save(&list).map_err(StoreError::List)?;
        }
        Ok(list)
    }

    /// What the file says. A missing one is like an empty list, and a damaged one is None.
    fn saved(&self) -> Result<Option<AccountList>, StoreError> {
        match fs::read(self.list_path()) {
            Ok(json) => Ok(serde_json::from_slice(&json).ok()),
            Err(error) if error.kind() == io::ErrorKind::NotFound => {
                Ok(Some(AccountList::default()))
            }
            Err(error) => Err(StoreError::List(error)),
        }
    }

    /// A crash leaves the old or the new list, never a part of it.
    fn save(&self, list: &AccountList) -> io::Result<()> {
        let new = self.folder.join(format!("{}.new", self.list));
        let json = serde_json::to_vec_pretty(list).expect("the list is valid JSON");
        let mut file = File::create(&new)?;
        file.write_all(&json)?;
        file.sync_all()?;
        // Windows cannot rename it while it is open.
        drop(file);
        fs::rename(new, self.list_path())
    }

    fn list_path(&self) -> PathBuf {
        self.folder.join(format!("{}.json", self.list))
    }

    /// Corrects the saved list by what the databases say.
    fn compare(&self, saved: Option<&AccountList>) -> Result<AccountList, StoreError> {
        let empty = AccountList::default();
        let saved = saved.unwrap_or(&empty);
        let mut accounts: Vec<Account> = Vec::new();
        let mut files = self.numbered_files()?;
        files.sort();
        for (number, _) in files.iter().filter(|(_, rest)| rest == ".db") {
            let file = self.numbered(*number);
            let before = saved.with_database(&file);
            let Some(account) = self.numbered_account(&file, before) else {
                continue;
            };
            let is_same = |known: &Account| known.name == account.name;
            match accounts.iter().position(is_same) {
                None => accounts.push(account),
                // Somebody has copied the file. The one in the list stays.
                Some(index) if before.is_some_and(is_same) => accounts[index] = account,
                Some(_) => {}
            }
        }
        if let Some(first) = self.first_account(saved, &accounts) {
            accounts.insert(0, first);
        }

        let mut list = AccountList {
            accounts,
            last_shown: None,
        };
        let shown = saved.last_shown.as_deref();
        let shown = shown.and_then(|name| list.find(name)).or_else(|| {
            let mut accounts = list.accounts.iter();
            let logged_in = accounts.find(|account| account.is_logged_in);
            logged_in.or(list.accounts.first())
        });
        list.last_shown = shown.map(|account| account.name.clone());
        Ok(list)
    }

    /// Whose a numbered database is. Without an owner, it is only half made and belongs to nobody.
    fn numbered_account(&self, file: &str, before: Option<&Account>) -> Option<Account> {
        match read_claims(&self.folder.join(file)) {
            Ok(claims) => {
                let Claims { in_use, owner } = claims?;
                Some(Account::new(owner?, file, in_use.as_ref()))
            }
            // Opening it says why. The other accounts still work.
            Err(error) => {
                log::failed("Reading whose a database is", &error);
                before.cloned()
            }
        }
    }

    /// Whose `fettle.db` is. It belongs to the account in `sync`, unless that one has a database of
    /// its own. Then an older Fettle has switched it, and it still belongs to the account from before.
    fn first_account(&self, saved: &AccountList, others: &[Account]) -> Option<Account> {
        let file = self.first();
        let has_own = |name: &str| others.iter().any(|account| account.name == name);
        let before = saved.with_database(&file);
        let before = before.filter(|account| !has_own(&account.name));
        let claims = match read_claims(&self.first_database()) {
            Ok(claims) => claims,
            Err(error) => {
                log::failed("Reading whose a database is", &error);
                return before.cloned();
            }
        };
        let in_use = claims.and_then(|claims| claims.in_use);
        if let Some(owner) = in_use.as_ref().filter(|owner| !has_own(&owner.account)) {
            return Some(Account::new(owner.clone(), &file, Some(owner)));
        }
        before.map(|account| Account {
            is_logged_in: false,
            is_taken: in_use.is_some(),
            ..account.clone()
        })
    }

    fn numbered(&self, number: u32) -> String {
        format!("{}-{number}.db", self.database)
    }

    /// Everything that belongs to a numbered database, such as its lock: the number and the rest of
    /// the name.
    fn numbered_files(&self) -> Result<Vec<(u32, String)>, StoreError> {
        let files = match fs::read_dir(&self.folder) {
            Ok(files) => files,
            Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(Vec::new()),
            Err(error) => return Err(StoreError::List(error)),
        };
        let mut numbered = Vec::new();
        for file in files {
            let name = file.map_err(StoreError::List)?.file_name();
            numbered.extend(self.parse(&name.to_string_lossy()));
        }
        Ok(numbered)
    }

    fn parse(&self, file: &str) -> Option<(u32, String)> {
        let name = file.strip_prefix(self.database)?.strip_prefix('-')?;
        let (number, rest) = name.split_at(name.find('.')?);
        let parsed: u32 = number.parse().ok()?;
        // Fettle never writes `02` or `+2`, and the first database has no number.
        let is_ours = parsed > 1 && parsed.to_string() == number;
        is_ours.then(|| (parsed, rest.to_owned()))
    }

    /// Makes an empty database with the first number that no file has. After a crash, it has an
    /// owner and gets into the list, or it has none and nobody uses it or its number.
    fn create(&self, owner: &Owner) -> Result<(), StoreError> {
        let files = self.numbered_files()?;
        let free = (2..).find(|number| files.iter().all(|(used, _)| used != number));
        let file = self.numbered(free.expect("there are fewer files than numbers"));
        let path = self.folder.join(file);
        // Never opens a file that is there after all.
        File::create_new(&path).map_err(StoreError::List)?;
        Store::open(&path)?.save_owner(owner)
    }
}

/// Jira shows an email address as the name of some people.
fn without_email(name: &str) -> String {
    let words = name.split(' ').map(|word| match word.split_once('@') {
        Some((user, host)) if !user.is_empty() && !host.is_empty() => user,
        _ => word,
    });
    words.collect::<Vec<_>>().join(" ")
}
