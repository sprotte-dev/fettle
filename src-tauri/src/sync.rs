//! Runs the sync in the background and tells the window about it.

use std::{
    convert::Infallible,
    sync::OnceLock,
    time::{Duration, Instant},
};

use fettle_core::{
    credentials::{Credentials, CredentialsError, Keychain},
    jira::{JiraClient, JiraError},
    list::ListId,
    store::Changed,
    sync::{
        LONGEST_WAIT, SYNC_INTERVAL, SyncError, Syncer,
        account::{CheckedLogin, log_out},
        lookup::Login,
        wait_before_next_sync,
    },
};
use jiff::Timestamp;
use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager, State};
use tokio::{
    sync::{mpsc, oneshot, watch},
    time::{sleep, sleep_until},
};

use crate::{LocalStore, commands::files::Files, notifications};

/// Switching back and forth between windows must not flood Jira with requests.
const SHORTEST_WAIT: Duration = Duration::from_secs(5);

#[derive(Clone, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SyncStatus {
    pub last_sync: Option<Timestamp>,
    /// Why the latest sync failed.
    pub error: Option<String>,
}

#[derive(Clone, Serialize)]
struct SyncEvent {
    status: SyncStatus,
    /// What the window has to load again.
    changed: Changed,
}

/// The login that Fettle uses, without the token.
#[derive(Clone, Default, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Session {
    pub login: LoginState,
    pub site: Option<String>,
    pub email: Option<String>,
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

#[derive(Default)]
pub struct Background {
    session: watch::Sender<Session>,
    /// Missing in versions that never sync.
    switches: OnceLock<mpsc::UnboundedSender<Switch>>,
    status: watch::Sender<SyncStatus>,
    focus: watch::Sender<()>,
    edits: watch::Sender<()>,
    creations: watch::Sender<()>,
    /// The lists on screen. A dashboard has several.
    visible: watch::Sender<Vec<ListId>>,
    login: watch::Sender<Option<Login>>,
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

    /// Compares the visible lists with Jira right away, because only Jira knows whether the new
    /// issue is on the board.
    pub fn issue_created(&self) {
        self.creations.send_replace(());
    }

    /// Loads these lists before all others.
    pub fn lists_shown(&self, lists: Vec<ListId>) {
        self.visible.send_if_modified(|visible| {
            let is_other = *visible != lists;
            *visible = lists;
            is_other
        });
    }

    /// Loads the lists soon that the user has just chosen.
    pub fn lists_chosen(&self) {
        self.visible.send_modify(|_| {});
    }

    #[cfg(debug_assertions)]
    pub fn show_demo(&self) {
        self.session
            .send_modify(|session| session.login = LoginState::Demo);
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
        result.await.map_err(|_| STOPPED)?
    }

    /// For requests that cannot wait for the sync.
    pub fn login(&self) -> Result<Login, String> {
        let login = self.login.borrow().clone();
        login.ok_or_else(|| {
            let error = self.status.borrow().error.clone();
            error.unwrap_or_else(|| "Fettle is still connecting to Jira.".to_owned())
        })
    }

    /// Like `login`, but only while it belongs to the saved issues. Another site can use the same
    /// IDs.
    pub fn login_for(&self, store: &LocalStore) -> Result<Login, String> {
        let login = self.login()?;
        let saved = store.with(|store| store.sync_state())?;
        if saved.is_some_and(|state| state.account == login.account()) {
            Ok(login)
        } else {
            Err("Fettle is still switching to your other Jira account.".to_owned())
        }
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
            creations: background.creations.subscribe(),
            visible: background.visible.subscribe(),
        };
        // A database that cannot be opened is reported below.
        if let Ok(last_sync) = crate::open_store().and_then(|store| store.last_sync()) {
            background
                .status
                .send_modify(|status| status.last_sync = last_sync);
        }

        loop {
            // Stopping the sync halfway is like losing the connection. A change that is on its way
            // counts as not confirmed, and the next sync with its account finds out.
            let Switch { login, done } = tokio::select! {
                biased;
                Some(switch) = switches.recv() => switch,
                never = keep_in_sync(&app, &mut signals) => match never {},
            };
            // The window can be gone by now.
            let _ = done.send(switch_login(&app, login).await);
        }
    });
}

async fn switch_login(app: &AppHandle, login: Option<CheckedLogin>) -> Result<(), String> {
    let background = app.state::<Background>();
    background.login.send_replace(None);
    let session = match &login {
        Some(login) => Session {
            login: LoginState::Keychain,
            site: Some(login.site().to_owned()),
            email: Some(login.email().to_owned()),
            is_rejected: false,
        },
        None => Session {
            login: LoginState::Missing,
            ..Default::default()
        },
    };
    let files = app.state::<Files>().cache();
    // Other Fettle processes and the Keychain can take their time.
    let switched = tauri::async_runtime::spawn_blocking(move || {
        let mut store = crate::open_store()?;
        match login {
            Some(login) => login.log_in(&mut store, &Keychain)?,
            None => log_out(&mut store, &Keychain)?,
        }
        // Files belong to the issues, which are gone after a switch.
        let account = store.sync_state()?.map(|state| state.account);
        files.forget_others(account.as_deref());
        Ok::<_, SyncError>(store.last_sync()?)
    });
    let last_sync = switched
        .await
        .expect("switching the login does not panic")
        .map_err(|error| error.to_string())?;

    background.status.send_replace(SyncStatus {
        last_sync,
        error: None,
    });
    background.session.send_replace(session);
    notifications::remove_all();
    notifications::update_badge(app);
    emit_session(app);
    emit(app, Changed::default());
    Ok(())
}

/// Uses the saved login for as long as nobody changes it.
async fn keep_in_sync(app: &AppHandle, signals: &mut Signals) -> Infallible {
    let background = app.state::<Background>();
    let mut rejected = None;
    loop {
        match connect(app, &rejected).await {
            Ok(Some((credentials, syncer))) => {
                sync_until_rejected(app, syncer, signals).await;
                background.login.send_replace(None);
                rejected = Some((credentials, Instant::now()));
                change_session(app, |session| session.is_rejected = true);
            }
            Ok(None) => {}
            Err(error) => {
                publish(app, None, Changed::default(), Some(&error));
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
    rejected: &Option<(Credentials, Instant)>,
) -> Result<Option<(Credentials, Syncer)>, SyncError> {
    // The Keychain may ask the user for permission, which can take any amount of time.
    let credentials = tauri::async_runtime::spawn_blocking(Credentials::load)
        .await
        .expect("reading the login does not panic")?;
    let site = JiraClient::new(&credentials).ok().map(|jira| jira.site());
    let is_from_environment = matches!(Credentials::from_environment(), Ok(Some(_)));
    change_session(app, |session| {
        session.login = if is_from_environment {
            LoginState::Environment
        } else {
            LoginState::Keychain
        };
        session.site = site;
        session.email = Some(credentials.email.clone());
    });
    if let Some((login, time)) = rejected
        && *login == credentials
        && time.elapsed() < LONGEST_WAIT
    {
        return Ok(None);
    }
    let syncer = Syncer::new(&credentials, crate::open_store()?)?;
    Ok(Some((credentials, syncer)))
}

/// What can happen while the sync waits.
struct Signals {
    focus: watch::Receiver<()>,
    edits: watch::Receiver<()>,
    creations: watch::Receiver<()>,
    visible: watch::Receiver<Vec<ListId>>,
}

/// Syncs in rounds, by default once a minute. The user's changes and a switch to another list come
/// in between, without postponing the next round.
async fn sync_until_rejected(app: &AppHandle, mut syncer: Syncer, signals: &mut Signals) {
    let mut failures = 0;
    let mut next_round = Instant::now();
    let mut needs_sync = true;
    loop {
        if Instant::now() >= next_round {
            // The round that starts now covers everything that happened before.
            signals.focus.mark_unchanged();
            signals.creations.mark_unchanged();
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
                // The next sync tries again.
                let _ = syncer.load_people().await;
            }
            Err(SyncError::Jira(JiraError::LoginRejected)) => return,
            Err(error) => {
                failures += 1;
                next_round = Instant::now() + wait_before_next_sync(&error, failures);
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
        tokio::select! {
            () = sleep_until(next_round.into()) => {}
            _ = next_focus => next_round = Instant::now(),
            _ = signals.edits.changed() => {}
            _ = signals.creations.changed() => next_round = Instant::now(),
            _ = signals.visible.changed() => needs_sync = failures > 0,
        }
    }
}

async fn sync(app: &AppHandle, syncer: &mut Syncer) -> Result<(), SyncError> {
    let result = syncer.sync().await;
    if result.is_ok() {
        let background = app.state::<Background>();
        // The first sync with a login can have switched the account. The window has to know before
        // it shows the lists of the other one.
        let login = syncer.login();
        let account = login.as_ref().map(|login| login.account().to_owned());
        if background.login.send_replace(login).is_none() {
            let files = app.state::<Files>().cache();
            files.forget_others(account.as_deref());
            background
                .session
                .send_modify(|session| session.is_rejected = false);
            emit_session(app);
        }
    }
    publish(
        app,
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
        let visible = signals.visible.borrow_and_update().clone();
        let result = syncer.load_next(&visible).await;
        match result {
            Ok(_) => notify(app, syncer.take_changed()),
            Err(ref error) => publish(app, None, syncer.take_changed(), Some(error)),
        }
        notifications::show(&syncer.take_alerts());
        if !result? {
            return Ok(true);
        }
        // Only now, so that lists make progress even when every sync takes long.
        if Instant::now() >= next_round {
            return Ok(false);
        }
    }
}

/// Tells the window how a sync ended and what it has to load again. Without a
/// `last_sync`, the known one stays.
pub fn publish(
    app: &AppHandle,
    last_sync: Option<Timestamp>,
    changed: Changed,
    error: Option<&SyncError>,
) {
    app.state::<Background>().status.send_modify(|status| {
        status.last_sync = last_sync.or(status.last_sync);
        status.error = error.map(ToString::to_string);
    });
    emit(app, changed);
}

/// Tells the window what it has to load again.
pub fn notify(app: &AppHandle, changed: Changed) {
    if !changed.is_empty() {
        emit(app, changed);
    }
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
    app.emit("session", ()).expect("the event is valid JSON");
}

fn emit(app: &AppHandle, changed: Changed) {
    if changed.lists.contains(&ListId::Inbox) {
        notifications::update_badge(app);
    }
    let status = app.state::<Background>().status.borrow().clone();
    app.emit("sync", SyncEvent { status, changed })
        .expect("the event is valid JSON");
}
