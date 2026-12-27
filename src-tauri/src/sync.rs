//! Runs the sync in the background and tells the window about it.

use std::time::{Duration, Instant};

use fettle_core::{
    credentials::Credentials,
    jira::JiraError,
    sync::{LONGEST_WAIT, SyncError, Syncer, wait_before_next_sync},
};
use jiff::Timestamp;
use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager, State};
use tokio::{sync::watch, time::sleep};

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
    /// Whether the window has to load the issues again.
    changed: bool,
}

#[derive(Default)]
pub struct Background {
    status: watch::Sender<SyncStatus>,
    focus: watch::Sender<()>,
}

impl Background {
    /// Syncs soon, because the user is about to look at the issues.
    pub fn window_focused(&self) {
        self.focus.send_replace(());
    }
}

#[tauri::command]
pub fn sync_status(background: State<Background>) -> SyncStatus {
    background.status.borrow().clone()
}

pub fn start(app: AppHandle) {
    tauri::async_runtime::spawn(async move {
        let background = app.state::<Background>();
        let mut focus = background.focus.subscribe();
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
                    sync_until_rejected(&app, syncer, &mut focus).await;
                    rejected = Some((credentials, Instant::now()));
                }
                Ok(None) => {}
                Err(error) => publish(&app, None, Err(&error)),
            }
            // Only the user can solve this, by logging in again or by unlocking the Keychain. The
            // window also gets focus when a Keychain prompt closes, which must not open the next.
            sleep(SHORTEST_WAIT).await;
            focus.mark_unchanged();
            let _ = focus.changed().await;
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

async fn sync_until_rejected(app: &AppHandle, mut syncer: Syncer, focus: &mut watch::Receiver<()>) {
    let mut failures = 0;
    loop {
        // The sync that starts now covers every earlier focus.
        focus.mark_unchanged();
        let result = syncer.sync().await;
        failures = if result.is_ok() { 0 } else { failures + 1 };
        publish(
            app,
            syncer.last_sync().ok().flatten(),
            result.as_ref().copied(),
        );

        let wait = wait_before_next_sync(&result, failures);
        match result {
            Err(SyncError::Jira(JiraError::LoginRejected)) => return,
            // Jira decides when it accepts requests again, even if the user is waiting.
            Err(SyncError::Jira(JiraError::RateLimited { .. })) => sleep(wait).await,
            _ => {
                sleep(SHORTEST_WAIT).await;
                tokio::select! {
                    () = sleep(wait - SHORTEST_WAIT) => {}
                    _ = focus.changed() => {}
                }
            }
        }
    }
}

/// Tells the window how a sync ended. Without a `last_sync`, the known one stays.
pub fn publish(app: &AppHandle, last_sync: Option<Timestamp>, result: Result<bool, &SyncError>) {
    let background = app.state::<Background>();
    background.status.send_modify(|status| {
        status.last_sync = last_sync.or(status.last_sync);
        status.error = result.err().map(ToString::to_string);
    });
    let event = SyncEvent {
        status: background.status.borrow().clone(),
        changed: result.unwrap_or(false),
    };
    app.emit("sync", event).expect("the event is valid JSON");
}
