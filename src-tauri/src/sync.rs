//! Runs the sync in the background and tells the window about it.

use std::{
    convert::Infallible,
    panic::AssertUnwindSafe,
    sync::OnceLock,
    time::{Duration, Instant},
};

use fettle_core::{
    app,
    credentials::{Credentials, CredentialsError},
    jira::{JiraClient, JiraError},
    list::ListId,
    log,
    store::{Changed, StoreError, SyncState},
    sync::{
        LONGEST_WAIT, SYNC_INTERVAL, SyncError, Syncer,
        account::{CheckedLogin, log_out},
        lookup::Login,
        wait_before_next_sync,
    },
};
use futures_util::FutureExt;
use jiff::{Timestamp, civil::Date};
use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager, State};
use tokio::{
    sync::{mpsc, oneshot, watch},
    time::{sleep, sleep_until},
};

use crate::{
    LocalStore, UNEXPECTED,
    commands::files::{forget_account, forget_unknown_accounts},
    notifications,
};

/// Switching back and forth between windows must not flood Jira with requests.
const SHORTEST_WAIT: Duration = Duration::from_secs(5);

#[derive(Clone, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SyncStatus {
    /// Whose sync this is. `None` before it is known.
    account: Option<String>,
    pub last_sync: Option<Timestamp>,
    /// Why the latest sync failed.
    pub error: Option<String>,
}

impl SyncStatus {
    /// Before anything has happened in this process.
    fn new(saved: Option<SyncState>) -> Self {
        Self {
            last_sync: saved.as_ref().and_then(SyncState::last_sync),
            account: saved.map(|state| state.account),
            error: None,
        }
    }

    /// Keeps nothing of another account.
    fn continue_for(&mut self, account: Option<&str>) {
        if self.account.as_deref() != account {
            *self = Self {
                account: account.map(str::to_owned),
                ..Self::default()
            };
        }
    }
}

#[derive(Clone, Serialize)]
struct SyncEvent {
    /// Whose data is different. A command can be ahead of the sync in `status`, after another
    /// process has switched the account. `None` when it could be anybody's.
    account: Option<String>,
    status: SyncStatus,
    /// What the window has to load again. Everything without it.
    changed: Option<Changed>,
}

/// The login or the account is different now.
#[derive(Clone, Serialize)]
struct SessionEvent {
    /// Whose data is saved, like in `SessionInfo`.
    account: Option<String>,
}

/// The login that Fettle uses, without the token.
#[derive(Clone, Default, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Session {
    pub login: LoginState,
    pub site: Option<String>,
    pub email: Option<String>,
    /// The last day of the token, if the user has said it.
    pub token_expires: Option<Date>,
    /// Jira does not accept the login any more.
    pub is_rejected: bool,
}

#[derive(Clone, Copy, Default, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum LoginState {
    /// The Keychain has not answered yet.
    #[default]
    Unknown,
    Missing,
    /// The Keychain or the environment variables could not be used. `SyncStatus` says why.
    Failed,
    Keychain,
    Environment,
    #[cfg(debug_assertions)]
    Demo,
}

/// Another login that the user has asked for, or none to log out.
struct Switch {
    login: Option<CheckedLogin>,
    done: oneshot::Sender<Result<(), String>>,
}

/// The lists on screen. A dashboard has several.
#[derive(Clone, Default, PartialEq)]
struct Visible {
    account: String,
    lists: Vec<ListId>,
}

impl Visible {
    /// None when the window still shows another account.
    fn lists_of(&self, account: Option<&str>) -> Vec<ListId> {
        // Until the first sync has ended, the window does not know the account.
        if self.account.is_empty() || Some(&*self.account) == account {
            self.lists.clone()
        } else {
            Vec::new()
        }
    }
}

#[derive(Default)]
pub struct Background {
    session: watch::Sender<Session>,
    /// Missing in versions that never sync.
    switches: OnceLock<mpsc::UnboundedSender<Switch>>,
    status: watch::Sender<SyncStatus>,
    focus: watch::Sender<()>,
    edits: watch::Sender<()>,
    comparisons: watch::Sender<()>,
    visible: watch::Sender<Visible>,
    login: watch::Sender<Option<Login>>,
    /// The saved token. Unlike `login`, it is there before the first sync and after Jira rejects it.
    token: watch::Sender<Option<String>>,
}

impl Background {
    /// Syncs soon, because the user is about to look at the issues.
    pub fn window_focused(&self) {
        self.focus.send_replace(());
    }

    /// Sends the change right away.
    pub fn issue_changed(&self) {
        self.edits.send_replace(());
    }

    /// Compares the visible lists with Jira right away, because only Jira knows which of them a new
    /// issue or a changed release has an effect on.
    pub fn compare_lists(&self) {
        self.comparisons.send_replace(());
    }

    /// Loads these lists before all others.
    pub fn lists_shown(&self, account: String, lists: Vec<ListId>) {
        self.visible.send_if_modified(|visible| {
            let shown = Visible { account, lists };
            let is_other = *visible != shown;
            *visible = shown;
            is_other
        });
    }

    pub fn is_visible(&self, account: &str, list: &ListId) -> bool {
        let visible = self.visible.borrow();
        visible.account == account && visible.lists.contains(list)
    }

    /// Loads the lists soon that the user has just chosen.
    pub fn lists_chosen(&self) {
        self.visible.send_modify(|_| {});
    }

    #[cfg(debug_assertions)]
    pub fn show_demo(&self) {
        self.session.send_modify(|session| {
            session.login = LoginState::Demo;
            session.site = Some(fettle_core::demo::SITE.into());
        });
        self.status
            .send_modify(|status| status.account = Some(fettle_core::demo::ACCOUNT.into()));
    }

    pub fn session(&self) -> Session {
        self.session.borrow().clone()
    }

    /// Changes the login, `None` logs out. The sync does it itself, so that nothing of the old
    /// account can arrive after that.
    pub async fn switch(&self, login: Option<CheckedLogin>) -> Result<(), String> {
        const STOPPED: &str = "Fettle is not syncing. Restart it.";
        let (done, result) = oneshot::channel();
        let switches = self.switches.get().ok_or(STOPPED)?;
        switches.send(Switch { login, done }).map_err(|_| STOPPED)?;
        result.await.map_err(|_| UNEXPECTED)?
    }

    /// Whether this is the token that Fettle has now.
    pub fn uses_token(&self, token: &str) -> bool {
        self.token.borrow().as_deref() == Some(token.trim())
    }

    /// For requests that cannot wait for the sync. There is no login while it belongs to another
    /// account than this one or the saved issues. Another site can use the same IDs.
    pub fn login_for_account(&self, store: &LocalStore, account: &str) -> Result<Login, String> {
        const CONNECTING: &str = "Fettle is still connecting to Jira.";
        let login = self.login.borrow().clone().ok_or_else(|| {
            let error = self.status.borrow().error.clone();
            error.unwrap_or_else(|| CONNECTING.to_owned())
        })?;
        let saved = store.state()?.map(|state| state.account);
        // The first sync has just ended, and the window is about to hear the account. Or another
        // process has logged out, and the sync is about to notice.
        if account.is_empty() || saved.is_none() {
            return Err(CONNECTING.into());
        }
        if saved.as_deref() != Some(login.account()) {
            return Err("Fettle is still switching to your other Jira account.".into());
        }
        if login.account() != account {
            return Err(StoreError::OtherAccount.to_string());
        }
        Ok(login)
    }
}

#[tauri::command]
pub fn sync_status(background: State<Background>) -> SyncStatus {
    background.status.borrow().clone()
}

pub fn start(app: AppHandle) {
    let (sender, mut switches) = mpsc::unbounded_channel();
    let background = app.state::<Background>();
    background
        .switches
        .set(sender)
        .expect("the sync starts only once");
    tauri::async_runtime::spawn(async move {
        let background = app.state::<Background>();
        let mut signals = Signals {
            focus: background.focus.subscribe(),
            edits: background.edits.subscribe(),
            comparisons: background.comparisons.subscribe(),
            visible: background.visible.subscribe(),
        };
        // A database that cannot be opened is reported below.
        background.status.send_replace(SyncStatus::new(saved(&app)));
        forget_unknown_accounts(&app);

        let mut panics = 0;
        loop {
            let work = sync_until_switch(&app, &mut switches, &mut signals, panics);
            if AssertUnwindSafe(work).catch_unwind().await.is_ok() {
                panics = 0;
            } else {
                panics = panics.saturating_add(1);
                show_panic(&app);
            }
        }
    });
}

/// Syncs until the user changes the login, and changes it. `panics` counts how often this has failed
/// since the last switch.
async fn sync_until_switch(
    app: &AppHandle,
    switches: &mut mpsc::UnboundedReceiver<Switch>,
    signals: &mut Signals,
    panics: u32,
) {
    let sync = async {
        wait_after_panics(panics, &mut signals.focus).await;
        keep_in_sync(app, signals).await
    };
    // Stopping the sync halfway is like losing the connection. A change that is on its way counts as
    // not confirmed, and the next sync with its account finds out.
    let Switch { login, done } = tokio::select! {
        biased;
        Some(switch) = switches.recv() => switch,
        never = sync => match never {},
    };
    // The window can be gone by now.
    let _ = done.send(switch_login(app, login).await);
}

/// Waits longer after every panic, because the next try can end the same way. Like after any failed
/// sync, the user can ask for it earlier.
async fn wait_after_panics(panics: u32, focus: &mut watch::Receiver<()>) {
    if panics == 0 {
        return;
    }
    focus.mark_unchanged();
    let next_focus = async {
        sleep(SHORTEST_WAIT).await;
        focus.changed().await
    };
    tokio::select! {
        () = sleep(SYNC_INTERVAL.saturating_mul(panics).min(LONGEST_WAIT)) => {}
        _ = next_focus => {}
    }
}

fn show_panic(app: &AppHandle) {
    log::note("The sync starts again soon");
    let account = saved_account(app);
    app.state::<Background>().status.send_modify(|status| {
        status.continue_for(account.as_deref());
        status.error =
            Some("The sync stopped because of an error in Fettle. It starts again soon.".into());
    });
    // What the sync had already saved can be anything, also of an account that is new here.
    emit_event(app, None, None);
    notifications::update_badge(app);
    // Without this, the window would keep waiting for the login.
    change_session(app, |session| {
        if session.login == LoginState::Unknown {
            session.login = LoginState::Failed;
        }
    });
}

async fn switch_login(app: &AppHandle, login: Option<CheckedLogin>) -> Result<(), String> {
    let background = app.state::<Background>();
    background.login.send_replace(None);
    let token = login.as_ref().map(|login| login.token().to_owned());
    let session = match &login {
        Some(login) => Session {
            login: LoginState::Keychain,
            site: Some(login.site().to_owned()),
            email: Some(login.email().to_owned()),
            token_expires: login.token_expires(),
            is_rejected: false,
        },
        None => Session {
            login: LoginState::Missing,
            ..Default::default()
        },
    };
    let window = app.clone();
    // Other Fettle processes and the Keychain can take their time.
    let switched = tauri::async_runtime::spawn_blocking(move || {
        let mut store = crate::open_store()?;
        let left = match login {
            Some(login) => login.log_in(&mut store, &app::logins())?,
            None => log_out(&mut store, &app::logins())?,
        };
        // Files belong to the issues, which are gone after a switch.
        if let Some(account) = left {
            forget_account(&window, &account);
        }
        Ok::<_, SyncError>(store.sync_state()?)
    });
    let status = switched
        .await
        .expect("switching the login does not panic")
        .inspect_err(|error| log::failed("Switching the login", error))
        .map(SyncStatus::new)
        .map_err(|error| error.to_string())?;

    let account = status.account.clone();
    background.status.send_replace(status);
    background.token.send_replace(token);
    background.session.send_replace(session);
    notifications::remove_all();
    notifications::update_badge(app);
    emit_session(app);
    emit(app, account.as_deref(), Changed::default());
    Ok(())
}

#[derive(Clone, Copy)]
enum LoginEnd {
    Rejected(Instant),
    Changed,
}

/// Uses the saved login for as long as nobody changes it.
async fn keep_in_sync(app: &AppHandle, signals: &mut Signals) -> Infallible {
    let background = app.state::<Background>();
    let mut previous = None;
    loop {
        match connect(app, &previous).await {
            Ok(Some((credentials, syncer))) => {
                let end = sync_until_login_ends(app, syncer, signals).await;
                background.login.send_replace(None);
                previous = Some((credentials, end));
                if matches!(end, LoginEnd::Changed) {
                    background.status.send_replace(SyncStatus::new(saved(app)));
                    // The other process may not have got everything, for example an open file.
                    forget_unknown_accounts(app);
                    change_session(app, |session| *session = Session::default());
                    notifications::remove_all();
                    notifications::update_badge(app);
                    continue;
                }
                change_session(app, |session| session.is_rejected = true);
            }
            Ok(None) => {}
            Err(error) => {
                log::failed("Reading the login", &error);
                let account = saved_account(app);
                publish(
                    app,
                    account.as_deref(),
                    None,
                    Changed::default(),
                    Some(&error),
                );
                let login = match error {
                    SyncError::Credentials(
                        CredentialsError::NotLoggedIn | CredentialsError::Damaged,
                    ) => LoginState::Missing,
                    _ => LoginState::Failed,
                };
                change_session(app, |session| session.login = login);
            }
        }
        // Only the user can solve this, by logging in again or by unlocking the Keychain. The
        // window also gets focus when a Keychain prompt closes, which must not open the next.
        sleep(SHORTEST_WAIT).await;
        signals.focus.mark_unchanged();
        let _ = signals.focus.changed().await;
    }
}

/// Returns `None` when Jira has just rejected the saved login. Trying it again and again could
/// make Jira block the account.
async fn connect(
    app: &AppHandle,
    previous: &Option<(Credentials, LoginEnd)>,
) -> Result<Option<(Credentials, Syncer)>, SyncError> {
    // The Keychain may ask the user for permission, which can take any amount of time.
    let (credentials, syncer) = tauri::async_runtime::spawn_blocking(|| {
        let environment = Credentials::from_environment()?;
        Syncer::from_saved(&crate::shown_database()?, &app::logins(), environment)
    })
    .await
    .expect("reading the login does not panic")?;
    if !can_connect(&credentials, previous.as_ref())? {
        return Ok(None);
    }
    let site = JiraClient::new(&credentials).ok().map(|jira| jira.site());
    let is_from_environment = matches!(Credentials::from_environment(), Ok(Some(_)));
    let token = Some(credentials.token.clone());
    app.state::<Background>().token.send_replace(token);
    change_session(app, |session| {
        session.login = if is_from_environment {
            LoginState::Environment
        } else {
            LoginState::Keychain
        };
        session.site = site;
        session.email = Some(credentials.email.clone());
        session.token_expires = credentials.token_expires;
    });
    Ok(Some((credentials, syncer)))
}

fn can_connect(
    credentials: &Credentials,
    previous: Option<&(Credentials, LoginEnd)>,
) -> Result<bool, SyncError> {
    let Some((_, end)) = previous.filter(|(login, _)| login == credentials) else {
        return Ok(true);
    };
    match end {
        // A fixed environment login can still point at the account that just left.
        LoginEnd::Changed => Err(SyncError::LoginChanged),
        LoginEnd::Rejected(time) => Ok(time.elapsed() >= LONGEST_WAIT),
    }
}

/// What can happen while the sync waits.
struct Signals {
    focus: watch::Receiver<()>,
    edits: watch::Receiver<()>,
    comparisons: watch::Receiver<()>,
    visible: watch::Receiver<Visible>,
}

/// Syncs in rounds, by default once a minute. The user's changes and a switch to another list come
/// in between, without postponing the next round.
async fn sync_until_login_ends(
    app: &AppHandle,
    mut syncer: Syncer,
    signals: &mut Signals,
) -> LoginEnd {
    let mut failures = 0;
    let mut next_round = Instant::now();
    let mut needs_sync = true;
    let window = app.clone();
    syncer.on_progress(move |account, changed| notify(&window, account, changed));
    loop {
        if Instant::now() >= next_round {
            // The round that starts now covers everything that happened before.
            signals.focus.mark_unchanged();
            signals.comparisons.mark_unchanged();
            syncer.begin_round();
            next_round = Instant::now() + SYNC_INTERVAL;
            needs_sync = true;
        }
        let mut result = Ok(true);
        if needs_sync {
            signals.edits.mark_unchanged();
            result = sync(app, &mut syncer).await.map(|()| true);
        }
        if result.is_ok() {
            result = load_lists(app, &mut syncer, signals, next_round).await;
        }

        needs_sync = true;
        match result {
            Ok(is_done) => {
                failures = 0;
                // This may have been a change of the user while the next try was far away.
                next_round = next_round.min(Instant::now() + SYNC_INTERVAL);
                if !is_done {
                    continue;
                }
            }
            Err(SyncError::Jira(JiraError::LoginRejected)) => {
                return LoginEnd::Rejected(Instant::now());
            }
            Err(SyncError::LoginChanged) => return LoginEnd::Changed,
            Err(error) => {
                failures += 1;
                next_round = retry_deadline(Instant::now(), &error, failures);
                // Jira decides when it accepts requests again, even if the user is waiting.
                if matches!(error, SyncError::Jira(JiraError::RateLimited { .. })) {
                    sleep_until(next_round.into()).await;
                    continue;
                }
            }
        }

        let next_focus = async {
            sleep(SHORTEST_WAIT).await;
            signals.focus.changed().await
        };
        // While Jira does not work at all, single changes have to wait as well.
        let next_attempt = syncer.next_attempt().filter(|_| failures == 0);
        let next_sync = next_attempt.map_or(next_round, |attempt| attempt.min(next_round));
        tokio::select! {
            () = sleep_until(next_sync.into()) => {}
            _ = next_focus => next_round = Instant::now(),
            _ = signals.edits.changed() => {}
            _ = signals.comparisons.changed() => next_round = Instant::now(),
            _ = signals.visible.changed() => needs_sync = failures > 0,
        }
    }
}

fn retry_deadline(now: Instant, error: &SyncError, failures: u32) -> Instant {
    now.checked_add(wait_before_next_sync(error, failures))
        .unwrap_or_else(|| now + LONGEST_WAIT)
}

async fn sync(app: &AppHandle, syncer: &mut Syncer) -> Result<(), SyncError> {
    let started = Instant::now();
    let previous = syncer.saved_account().map(str::to_owned);
    let result = syncer.sync().await;
    log::ended("A sync", started.elapsed(), result.as_ref().err());
    // The first sync with a login can have switched the account, also when it failed after that.
    if let Some(account) = syncer.take_left_account() {
        forget_account(app, &account);
    }
    let account = syncer.saved_account().map(str::to_owned);
    let mut is_other_session = account != previous;
    if result.is_ok() {
        let background = app.state::<Background>();
        if background.login.send_replace(syncer.login()).is_none() {
            background
                .session
                .send_modify(|session| session.is_rejected = false);
            is_other_session = true;
        }
    }
    // The window has to know about another account before it shows its lists. Until then, it ignores
    // what comes below.
    if is_other_session {
        emit_session(app);
        // After logging in or out, `open_store` already does this.
        if let Err(error) = crate::accounts().read() {
            log::failed("Reading the list of accounts", &error);
        }
    }
    publish(
        app,
        account.as_deref(),
        syncer.last_sync().ok().flatten(),
        // A failed sync may still have sent some changes.
        syncer.take_changed(),
        result.as_ref().err(),
    );
    result
}

/// Loads all lists that are due. Returns `false` when a sync has to come in between.
async fn load_lists(
    app: &AppHandle,
    syncer: &mut Syncer,
    signals: &mut Signals,
    next_round: Instant,
) -> Result<bool, SyncError> {
    loop {
        if signals.edits.has_changed().unwrap_or_default() {
            return Ok(false);
        }
        let account = syncer.saved_account().map(str::to_owned);
        let account = account.as_deref();
        let visible = signals.visible.borrow_and_update().lists_of(account);
        let result = syncer.load_next(&visible).await;
        let changed = syncer.take_changed();
        match result {
            Ok(_) if changed.is_empty() => {}
            Ok(_) => emit(app, account, changed),
            Err(ref error) => {
                log::failed("Loading the lists", error);
                publish(app, account, None, changed, Some(error));
            }
        }
        let alerts = syncer.take_alerts();
        if !alerts.is_empty()
            && let Some(login) = syncer.login()
        {
            notifications::show(app, login.account(), &alerts);
        }
        let is_done = !result?;
        // Only now, so that lists make progress even when every sync takes long.
        if is_done || Instant::now() >= next_round {
            let result = people_result(syncer.load_people().await);
            if let Err(ref error) = result {
                publish(app, account, None, syncer.take_changed(), Some(error));
            }
            return result.map(|()| is_done);
        }
    }
}

/// People are optional, but a rejected login or a rate limit applies to all requests.
fn people_result(result: Result<(), SyncError>) -> Result<(), SyncError> {
    match result {
        Err(SyncError::Jira(JiraError::LoginRejected | JiraError::RateLimited { .. })) => result,
        _ => Ok(()),
    }
}

/// Tells the window how a sync ended and what it has to load again. Without a
/// `last_sync`, the known one of the account stays.
pub fn publish(
    app: &AppHandle,
    account: Option<&str>,
    last_sync: Option<Timestamp>,
    changed: Changed,
    error: Option<&SyncError>,
) {
    app.state::<Background>().status.send_modify(|status| {
        status.continue_for(account);
        status.last_sync = last_sync.or(status.last_sync);
        status.error = error.map(ToString::to_string);
    });
    emit(app, account, changed);
}

/// Tells the window what it has to load again of this account.
pub fn notify(app: &AppHandle, account: &str, changed: Changed) {
    if !changed.is_empty() {
        emit(app, Some(account), changed);
    }
}

/// What is saved, if the database can say it.
fn saved(app: &AppHandle) -> Option<SyncState> {
    app.state::<LocalStore>().state().ok().flatten()
}

fn saved_account(app: &AppHandle) -> Option<String> {
    saved(app).map(|state| state.account)
}

/// Tells the window when the login is different now.
fn change_session(app: &AppHandle, change: impl FnOnce(&mut Session)) {
    let mut session = app.state::<Background>().session();
    change(&mut session);
    let background = app.state::<Background>();
    if background.session.send_replace(session.clone()) != session {
        emit_session(app);
    }
}

fn emit_session(app: &AppHandle) {
    let account = saved_account(app);
    app.emit("session", SessionEvent { account })
        .expect("the event is valid JSON");
}

fn emit(app: &AppHandle, account: Option<&str>, changed: Changed) {
    let has_news = changed.lists.contains(&ListId::Inbox);
    emit_event(app, account, Some(changed));
    // The window comes first, because this waits for the system.
    if has_news {
        notifications::update_badge(app);
    }
}

fn emit_event(app: &AppHandle, account: Option<&str>, changed: Option<Changed>) {
    let event = SyncEvent {
        account: account.map(str::to_owned),
        status: app.state::<Background>().status.borrow().clone(),
        changed,
    };
    app.emit("sync", event).expect("the event is valid JSON");
}

#[cfg(test)]
impl From<Login> for Background {
    fn from(login: Login) -> Self {
        Self {
            login: watch::Sender::new(Some(login)),
            ..Self::default()
        }
    }
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

    #[test]
    fn the_status_keeps_nothing_of_another_account() {
        let synced = "2027-01-02T10:00:00Z";
        let mut status = SyncStatus {
            account: Some("a".into()),
            last_sync: Some(synced.parse().unwrap()),
            error: Some("No connection".into()),
        };
        status.continue_for(Some("a"));
        let known = json!({ "account": "a", "lastSync": synced, "error": "No connection" });
        assert_eq!(json!(status), known);
        status.continue_for(Some("b"));
        let fresh = json!({ "account": "b", "lastSync": null, "error": null });
        assert_eq!(json!(status), fresh);
    }

    #[test]
    fn only_lists_of_the_account_come_first() {
        let background = Background::default();
        let lists_of = |account| background.visible.borrow().lists_of(account);
        // Before the first sync, neither side knows the account. The sync is the first to know.
        background.lists_shown(String::new(), vec![ListId::Mine]);
        assert_eq!(lists_of(None), [ListId::Mine]);
        assert_eq!(lists_of(Some("a")), [ListId::Mine]);

        background.lists_shown("a".into(), vec![ListId::Mine]);
        assert_eq!(lists_of(Some("a")), [ListId::Mine]);
        assert!(lists_of(Some("b")).is_empty());
        assert!(background.is_visible("a", &ListId::Mine));
        assert!(!background.is_visible("b", &ListId::Mine));
    }

    #[test]
    fn an_external_switch_requires_a_fresh_login() {
        let mut login = Credentials {
            site: "demo".into(),
            email: "me@example.com".into(),
            token: "old".into(),
            token_expires: None,
        };
        assert!(can_connect(&login, None).unwrap());
        let changed = (login.clone(), LoginEnd::Changed);
        assert!(matches!(
            can_connect(&login, Some(&changed)),
            Err(SyncError::LoginChanged)
        ));
        let rejected = (login.clone(), LoginEnd::Rejected(Instant::now()));
        assert!(!can_connect(&login, Some(&rejected)).unwrap());
        login.token = "new".into();
        assert!(can_connect(&login, Some(&changed)).unwrap());
        assert!(can_connect(&login, Some(&rejected)).unwrap());
    }

    #[tokio::test(start_paused = true)]
    async fn waits_longer_after_every_panic_unless_the_user_returns() {
        let (user, mut focus) = watch::channel(());
        let minutes = async |panics, focus: &mut _| {
            let start = tokio::time::Instant::now();
            wait_after_panics(panics, focus).await;
            start.elapsed().as_secs_f64() / 60.0
        };
        assert_eq!(minutes(0, &mut focus).await, 0.0);
        assert_eq!(minutes(1, &mut focus).await, 1.0);
        assert_eq!(minutes(2, &mut focus).await, 2.0);
        assert_eq!(minutes(u32::MAX, &mut focus).await, 15.0);
        // Only what the user does after the panic counts.
        user.send_replace(());
        assert_eq!(minutes(2, &mut focus).await, 2.0);
        let (waited, ()) = tokio::join!(minutes(2, &mut focus), async {
            sleep(Duration::from_secs(1)).await;
            user.send_replace(());
        });
        assert_eq!(waited, 5.0 / 60.0);
    }

    #[test]
    fn people_refresh_obeys_login_and_rate_limits_but_tolerates_other_errors() {
        let now = Instant::now();
        for (seconds, wait) in [(3600, Duration::from_secs(3600)), (u64::MAX, LONGEST_WAIT)] {
            let error = JiraError::RateLimited {
                retry_after: Some(Duration::from_secs(seconds)),
            };
            let error = people_result(Err(error.into())).unwrap_err();
            assert_eq!(retry_deadline(now, &error, 1), now + wait);
        }
        assert!(matches!(
            people_result(Err(JiraError::LoginRejected.into())),
            Err(SyncError::Jira(JiraError::LoginRejected))
        ));
        people_result(Err(JiraError::IncompleteResults.into())).unwrap();
    }
}
