use std::env;

use fettle_core::app;
use tauri::AppHandle;
use windows::{
    ApplicationModel::{
        Activation::ActivationKind, AppInstance, StartupTask, StartupTaskState as State,
    },
    core::h,
};
use windows_registry::CURRENT_USER;

use super::Autostart;
use crate::commands::updates::is_installed;

/// What Windows starts without a package. The uninstaller of Tauri removes the value with the name
/// of the app.
const RUN: &str = r"Software\Microsoft\Windows\CurrentVersion\Run";
const ARGUMENT: &str = "--autostart";

/// From `src-tauri/msix/AppxManifest.xml`.
fn task() -> windows::core::Result<StartupTask> {
    StartupTask::GetAsync(h!("Fettle"))?.join()
}

pub fn read(app: &AppHandle) -> Result<Option<Autostart>, String> {
    if app::package_family().is_some() {
        let state = task().and_then(|task| task.State());
        return Ok(Some(match state.map_err(|error| error.message())? {
            State::Enabled | State::EnabledByPolicy => Autostart::On,
            State::DisabledByUser | State::DisabledByPolicy => Autostart::Blocked,
            _ => Autostart::Off,
        }));
    }
    if !is_installed() {
        return Ok(None);
    }
    let value = CURRENT_USER
        .open(RUN)
        .and_then(|key| key.get_string(&app.package_info().name));
    Ok(Some(if value.is_ok() {
        Autostart::On
    } else {
        Autostart::Off
    }))
}

pub fn set(app: &AppHandle, is_on: bool) -> Result<(), String> {
    if app::package_family().is_some() {
        let result = task().and_then(|task| {
            if is_on {
                task.RequestEnableAsync()?.join().map(drop)
            } else {
                task.Disable()
            }
        });
        return result.map_err(|error| error.message());
    }
    let name = &app.package_info().name;
    let program = env::current_exe().map_err(|error| error.to_string())?;
    let result = CURRENT_USER.create(RUN).and_then(|key| {
        if is_on {
            key.set_string(name, format!("\"{}\" {ARGUMENT}", program.display()))
        } else {
            key.remove_value(name)
        }
    });
    result.map_err(|error| error.message())
}

/// Whether Windows has opened Fettle because the user has logged in.
pub fn was_used() -> bool {
    if app::package_family().is_none() {
        return env::args().any(|argument| argument == ARGUMENT);
    }
    let kind = AppInstance::GetActivatedEventArgs().and_then(|event| event.Kind());
    kind.is_ok_and(|kind| kind == ActivationKind::StartupTask)
}
