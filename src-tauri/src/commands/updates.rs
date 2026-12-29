//! Finds a newer version of Fettle on GitHub and puts it in the place of this one.
//!
//! Only a release has the key that updates are signed with. All other versions never look.

use std::{env, sync::Mutex, time::Duration};

use serde::Serialize;
use tauri::{AppHandle, State, ipc::Channel};
use tauri_plugin_updater::{Update, UpdaterExt};

const LONGEST_CHECK: Duration = Duration::from_secs(30);

/// A newer version, with its package once that is downloaded.
type Found = (Update, Option<Vec<u8>>);

/// The newer version that was found last.
#[derive(Default)]
pub struct Updates(Mutex<Option<Found>>);

impl Updates {
    fn found(&self) -> Result<Found, String> {
        let found = self.0.lock().expect("nothing panics with it").clone();
        found.ok_or_else(|| "There is no newer version.".to_owned())
    }

    fn set(&self, found: Option<Found>) {
        *self.0.lock().expect("nothing panics with it") = found;
    }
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
        let updater = app.updater_builder().timeout(LONGEST_CHECK).build()?;
        updater.check().await
    };
    let update = check
        .await
        .map_err(|error| format!("Fettle could not look for a new version: {error}"))?;
    let new = update.as_ref().map(|update| NewVersion {
        version: update.version.clone(),
        notes: update.body.clone().unwrap_or_default(),
    });
    updates.set(update.map(|update| (update, None)));
    Ok(new)
}

/// Loads the new version and checks its signature. `on_progress` receives the percentage.
#[tauri::command]
pub async fn download_update(
    updates: State<'_, Updates>,
    on_progress: Channel<u64>,
) -> Result<(), String> {
    let (update, package) = updates.found()?;
    if package.is_some() {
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
    updates.set(Some((update, Some(package))));
    Ok(())
}

/// Replaces this version with the downloaded one and starts it. Only returns when that fails.
#[tauri::command(async)]
pub fn install_update(app: AppHandle, updates: State<Updates>) -> Result<(), String> {
    let (update, package) = updates.found()?;
    let package = package.ok_or("The new version is not downloaded yet.")?;
    update
        .install(package)
        .map_err(|error| format!("Fettle could not replace itself: {error}"))?;
    app.restart()
}
