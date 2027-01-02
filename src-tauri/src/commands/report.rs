//! What a user can add to a report about a problem. See `fettle_core::log` for what it may contain.

use std::{
    fs,
    path::{Path, PathBuf},
};

use fettle_core::{
    app,
    log::{self, Place, System},
};
use serde::Deserialize;
use tauri::AppHandle;

use super::updates::can_update;
use crate::{database, is_demo};

/// The ID of the versions that people install.
const RELEASED: &str = "dev.sprotte.fettle";
/// Of the places that an error has gone through.
const MOST_PLACES: usize = 8;

/// An error in the window. It has no text, because that could quote an issue.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WindowError {
    part: Part,
    name: String,
    /// The number of an error that comes from React.
    react: Option<u32>,
    places: Vec<(String, u32, u32)>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
enum Part {
    List,
    Issue,
    Window,
    /// Something that shows nothing, such as the answer to a click.
    Background,
}

/// The names that the log may contain. Everybody can throw an error with a name of their own.
const ERROR_NAMES: [&str; 12] = [
    "AbortError",
    "DataCloneError",
    "Error",
    "InvalidStateError",
    "NotAllowedError",
    "NotFoundError",
    "QuotaExceededError",
    "RangeError",
    "ReferenceError",
    "SecurityError",
    "SyntaxError",
    "TypeError",
];

fn known_name(name: &str) -> &'static str {
    let known = ERROR_NAMES.into_iter().find(|known| *known == name);
    known.unwrap_or("another error")
}

#[tauri::command(async)]
pub fn log_window_error(app: AppHandle, error: WindowError) {
    let part = match error.part {
        Part::List => "A list in the window",
        Part::Issue => "An issue in the window",
        Part::Window => "The window",
        Part::Background => "Something in the window",
    };
    // Versions in development have none.
    let own: Vec<String> = app
        .asset_resolver()
        .iter()
        .map(|(name, _)| name.trim_start_matches('/').to_owned())
        .collect();
    let places = own_places(&error.places, &own);
    log::window_failed(part, known_name(&error.name), error.react, &places);
}

/// The window reads these from a text, so they can be anything.
fn own_places<'a>(places: &'a [(String, u32, u32)], own: &[String]) -> Vec<Place<'a>> {
    let places = places.iter().filter(|(file, ..)| own.contains(file));
    places
        .take(MOST_PLACES)
        .map(|(file, line, column)| Place {
            file,
            line: *line,
            column: *column,
        })
        .collect()
}

/// The version, the system and the latest part of the log, for the user to read and to copy.
#[tauri::command(async)]
pub fn read_diagnostics(app: AppHandle) -> String {
    let version = env!("CARGO_PKG_VERSION");
    let origin = origin(&app);
    let system = system();
    let engine = tauri::webview_version().unwrap_or_default();
    let engine: String = engine
        .chars()
        .filter(|letter| letter.is_ascii_digit() || *letter == '.')
        .collect();
    let database = database();
    let size = megabytes(&database);
    let log = log::report(&log_file(&database));
    format!(
        "Fettle {version} ({origin})\n{system}, web view {engine}\nDatabase: {size}\n\nLog (UTC)\n{log}"
    )
}

fn origin(app: &AppHandle) -> &'static str {
    #[cfg(windows)]
    if app::package_family().is_some() {
        return "Microsoft Store";
    }
    if is_demo() {
        "made-up data"
    } else if app::ID != RELEASED {
        // The rest of the ID can name a folder.
        "development"
    } else if can_update(app) {
        "download"
    } else {
        "self-built"
    }
}

/// Together with what is not merged into the database yet.
fn megabytes(database: &Path) -> String {
    let size = |path: &Path| fs::metadata(path).map(|file| file.len());
    match size(database) {
        Ok(bytes) => {
            let bytes = bytes + size(&database.with_extension("db-wal")).unwrap_or_default();
            format!("{}.{} MB", bytes / 1_000_000, bytes / 100_000 % 10)
        }
        Err(_) => "missing".into(),
    }
}

fn log_file(database: &Path) -> PathBuf {
    database.with_file_name("fettle.log")
}

/// Everything after this appears in the log. Fettle also runs without one.
pub fn start_log() {
    // All databases are in the same folder.
    log::start(log_file(&app::database()));
}

#[cfg(target_os = "macos")]
pub fn system() -> System {
    let version = objc2_foundation::NSProcessInfo::processInfo().operatingSystemVersion();
    let parts = [
        version.majorVersion,
        version.minorVersion,
        version.patchVersion,
    ];
    System {
        name: "macOS",
        version: parts.map(|part| part.try_into().unwrap_or_default()),
    }
}

/// The version of the kernel. The name of the distribution is a text that is not ours.
#[cfg(target_os = "linux")]
pub fn system() -> System {
    let release = fs::read_to_string("/proc/sys/kernel/osrelease").unwrap_or_default();
    System {
        name: "Linux",
        version: kernel_version(&release),
    }
}

/// Of a release such as `6.8.0-45-generic`.
#[cfg(target_os = "linux")]
fn kernel_version(release: &str) -> [u32; 3] {
    let is_version = |letter: char| letter.is_ascii_digit() || letter == '.';
    // What follows belongs to the distribution.
    let version = release.split(|letter| !is_version(letter)).next();
    let mut numbers = version
        .unwrap_or_default()
        .split('.')
        .map(|number| number.parse().unwrap_or_default());
    [(); 3].map(|()| numbers.next().unwrap_or_default())
}

/// Windows 11 still calls itself 10. Only the build tells them apart.
#[cfg(windows)]
pub fn system() -> System {
    let key = windows_registry::LOCAL_MACHINE.open(r"SOFTWARE\Microsoft\Windows NT\CurrentVersion");
    let build = key.as_ref().ok().and_then(|key| {
        let build = key.get_string("CurrentBuildNumber").ok()?;
        build.parse().ok()
    });
    let update = key.as_ref().ok().and_then(|key| key.get_u32("UBR").ok());
    System {
        name: "Windows",
        version: [10, build.unwrap_or_default(), update.unwrap_or_default()],
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn takes_nothing_from_the_window_that_somebody_could_have_written() {
        let error = r#"{
            "part": "issue", "name": "Order tea for Sam", "react": null,
            "places": [["assets/index-1.js", 1, 20], ["Order tea.js", 1, 2]]
        }"#;
        let error: WindowError = serde_json::from_str(error).unwrap();
        assert_eq!(known_name(&error.name), "another error");
        let places = own_places(&error.places, &["assets/index-1.js".to_owned()]);
        assert_eq!(places.len(), 1);
        assert_eq!(places[0].file, "assets/index-1.js");
    }

    #[test]
    fn knows_the_version_of_the_system() {
        let [major, minor, _] = system().version;
        assert!(major >= if cfg!(target_os = "linux") { 4 } else { 10 });
        assert!(!cfg!(windows) || minor > 10_000);
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn reads_the_version_of_the_kernel() {
        assert_eq!(kernel_version("6.8.0-45-generic\n"), [6, 8, 0]);
        assert_eq!(kernel_version("7.1-rc2"), [7, 1, 0]);
        assert_eq!(kernel_version("7.1-2-custom"), [7, 1, 0]);
        assert_eq!(kernel_version(""), [0, 0, 0]);
    }

    #[test]
    fn names_the_size_of_the_database() {
        let folder = tempfile::tempdir().unwrap();
        let database = folder.path().join("fettle.db");
        assert_eq!(megabytes(&database), "missing");
        fs::write(&database, vec![0; 1_200_000]).unwrap();
        fs::write(folder.path().join("fettle.db-wal"), vec![0; 150_000]).unwrap();
        assert_eq!(megabytes(&database), "1.3 MB");
    }
}
