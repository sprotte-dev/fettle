//! Runs the sync in the background and tells the window about it.

use std::time::{Duration, Instant};

use fettle_core::{
    credentials::Credentials,
    jira::JiraError,
    list::ListId,
    store::Changed,
    sync::{LONGEST_WAIT, SYNC_INTERVAL, SyncError, Syncer, lookup::Login, wait_before_next_sync},
};
use jiff::Timestamp;
use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager, State};
use tokio::{
    sync::watch,
    time::{sleep, sleep_until},
};

use crate::LocalStore;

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

#[derive(Default)]
pub struct Background {
    status: watch::Sender<SyncStatus>,
    focus: watch::Sender<()>,
    edits: watch::Sender<()>,
    /// The list on screen.
    visible: watch::Sender<Option<ListId>>,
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

    /// Loads this list before all others.
    pub fn list_shown(&self, list: ListId) {
        self.visible.send_if_modified(|visible| {
            let is_other = visible.as_ref() != Some(&list);
            *visible = Some(list);
            is_other
        });
    }

    /// Loads the lists of a project soon that the user has just chosen.
    pub fn projects_chosen(&self) {
        self.visible.send_modify(|_| {});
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
    tauri::async_runtime::spawn(async move {
        let background = app.state::<Background>();
        let mut signals = Signals {
            focus: background.focus.subscribe(),
            edits: background.edits.subscribe(),
            visible: background.visible.subscribe(),
        };
        // A database that cannot be opened is reported below.
        if let Ok(Some(state)) = crate::open_store().and_then(|store| store.sync_state()) {
            background
                .status
                .send_modify(|status| status.last_sync = Some(state.synced));
        }

        let mut rejected = None;
        loop {
            match connect(&rejected).await {
                Ok(Some((credentials, syncer))) => {
                    sync_until_rejected(&app, syncer, &mut signals).await;
                    background.login.send_replace(None);
                    rejected = Some((credentials, Instant::now()));
                }
                Ok(None) => {}
                Err(error) => publish(&app, None, Changed::default(), Some(&error)),
            }
            // Only the user can solve this, by logging in again or by unlocking the Keychain. The
            // window also gets focus when a Keychain prompt closes, which must not open the next.
            sleep(SHORTEST_WAIT).await;
            signals.focus.mark_unchanged();
            let _ = signals.focus.changed().await;
        }
    });
}

/// Returns `None` when Jira has just rejected the saved login. Trying it again and again could
/// make Jira block the account.
async fn connect(
    rejected: &Option<(Credentials, Instant)>,
) -> Result<Option<(Credentials, Syncer)>, SyncError> {
    // The Keychain may ask the user for permission, which can take any amount of time.
    let credentials = tauri::async_runtime::spawn_blocking(Credentials::load)
        .await
        .expect("reading the login does not panic")?;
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
    visible: watch::Receiver<Option<ListId>>,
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
            _ = signals.visible.changed() => needs_sync = failures > 0,
        }
    }
}

async fn sync(app: &AppHandle, syncer: &mut Syncer) -> Result<(), SyncError> {
    let result = syncer.sync().await;
    publish(
        app,
        syncer.last_sync().ok().flatten(),
        // A failed sync may still have sent some changes.
        syncer.take_changed(),
        result.as_ref().err(),
    );
    if result.is_ok() {
        let background = app.state::<Background>();
        background.login.send_replace(syncer.login());
    }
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
        let result = syncer.load_next(visible.as_ref()).await;
        match result {
            Ok(_) => notify(app, syncer.take_changed()),
            Err(ref error) => publish(app, None, syncer.take_changed(), Some(error)),
        }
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

fn emit(app: &AppHandle, changed: Changed) {
    let status = app.state::<Background>().status.borrow().clone();
    app.emit("sync", SyncEvent { status, changed })
        .expect("the event is valid JSON");
}
