//! Finds a newer version of Fettle on GitHub and puts it in the place of this one.
//!
//! Only a release has the key that updates are signed with. All other versions never look.

use std::{env, sync::Mutex, time::Duration};

use serde::Serialize;
use tauri::{AppHandle, State, ipc::Channel};
use tauri_plugin_updater::{Update, UpdaterExt};

const LONGEST_CHECK: Duration = Duration::from_secs(30);
/// How long GitHub may stay silent. A whole download can take longer.
const LONGEST_SILENCE: Duration = Duration::from_secs(30);

#[derive(Default)]
pub struct Updates {
    /// The newer version that was found last.
    found: Mutex<Option<Update>>,
    /// What was downloaded last. It can be older than what was found.
    package: Mutex<Option<(Update, Vec<u8>)>>,
}

#[derive(Serialize)]
pub struct NewVersion {
    version: String,
    /// What is new, in words for the user.
    notes: String,
}

/// Whether this version of Fettle can be updated.
pub fn can_update(app: &AppHandle) -> bool {
    let updater = app.config().plugins.0.get("updater");
    let key = updater.and_then(|updater| updater["pubkey"].as_str());
    key.is_some_and(|key| !key.is_empty())
}

/// Asks GitHub for the latest release.
#[tauri::command]
pub async fn find_update(
    app: AppHandle,
    updates: State<'_, Updates>,
) -> Result<Option<NewVersion>, String> {
    if !can_update(&app) {
        return Ok(None);
    }
    let check = async {
        let updater = app
            .updater_builder()
            .timeout(LONGEST_CHECK)
            // Also for the download. By default, the request names the version of the updater,
            // which says how old Fettle is.
            .configure_client(|client| client.user_agent("Fettle").read_timeout(LONGEST_SILENCE))
            .build()?;
        updater.check().await
    };
    let update = check
        .await
        .map_err(|error| format!("Fettle could not look for a new version: {error}"))?;
    let new = update.as_ref().map(|update| NewVersion {
        version: update.version.clone(),
        notes: update.body.clone().unwrap_or_default(),
    });
    *updates.found.lock().expect("nothing panics with it") = update;
    Ok(new)
}

/// Loads the version that the user has chosen and checks its signature. `on_progress` receives the
/// percentage.
#[tauri::command]
pub async fn download_update(
    updates: State<'_, Updates>,
    version: String,
    on_progress: Channel<u64>,
) -> Result<(), String> {
    let update = updates
        .found
        .lock()
        .expect("nothing panics with it")
        .clone();
    let update = update
        .filter(|update| update.version == version)
        .ok_or("This is no longer the latest version. Close this and look for a new one again.")?;
    let is_loaded = updates
        .package
        .lock()
        .expect("nothing panics with it")
        .as_ref()
        .is_some_and(|(loaded, _)| {
            loaded.version == version && loaded.signature == update.signature
        });
    if is_loaded {
        return Ok(());
    }
    // macOS runs a download from a hidden, read-only place until the user moves it.
    let program = env::current_exe().map_err(|error| error.to_string())?;
    if program.iter().any(|folder| folder == "AppTranslocation") {
        return Err(
            "Fettle has to be in the Applications folder for this. Quit it, move it there and \
             open it again."
                .into(),
        );
    }
    let (mut received, mut shown) = (0, 0);
    let package = update
        .download(
            |bytes, total| {
                received += bytes as u64;
                let percentage = total.map_or(0, |total| received * 100 / total.max(1));
                if percentage > shown {
                    shown = percentage;
                    let _ = on_progress.send(percentage);
                }
            },
            || {},
        )
        .await
        .map_err(|error| format!("The new version could not be downloaded: {error}"))?;
    *updates.package.lock().expect("nothing panics with it") = Some((update, package));
    Ok(())
}

/// Replaces this version with the downloaded one and starts it. Only returns when that fails.
#[tauri::command(async)]
pub fn install_update(
    app: AppHandle,
    updates: State<Updates>,
    version: String,
) -> Result<(), String> {
    let package = updates
        .package
        .lock()
        .expect("nothing panics with it")
        .clone();
    let (update, package) = package
        .filter(|(update, _)| update.version == version)
        .ok_or("The new version is not downloaded yet.")?;
    update
        .install(package)
        .map_err(|error| format!("Fettle could not replace itself: {error}"))?;
    app.restart()
}
