//! Which Fettle this is. The installed app and versions in development keep separate data.

use std::{env, path::PathBuf};

#[cfg(windows)]
use windows_sys::Win32::{
    Foundation::ERROR_SUCCESS,
    Storage::Packaging::Appx::{GetCurrentPackageFamilyName, PACKAGE_FAMILY_NAME_MAX_LENGTH},
};

/// Names the database folder and the saved login. Only `bun run install-app` sets the ID of the
/// installed app. Every other build is a version in development and must not touch its data.
pub const ID: &str = match option_env!("FETTLE_APP_ID") {
    Some(id) => id,
    None => "dev.sprotte.fettle.dev",
};

/// In texts for the user.
pub const COMPUTER: &str = if cfg!(windows) { "this PC" } else { "this Mac" };

#[cfg(target_os = "macos")]
fn library() -> PathBuf {
    env::home_dir()
        .expect("every macOS user has a home folder")
        .join("Library")
}

#[cfg(target_os = "macos")]
fn data_folder() -> PathBuf {
    library().join("Application Support").join(ID)
}

/// macOS may delete it when it needs space.
#[cfg(target_os = "macos")]
fn cache_folder() -> PathBuf {
    library().join("Caches").join(ID)
}

/// Not the roaming folder, which Windows can copy to other computers while the database is open.
///
/// For an app from the Microsoft Store, Windows moves this folder into the one of the package, where
/// other programs do not find it. They get paths of attachments from Fettle, so it names the real one.
#[cfg(windows)]
fn data_folder() -> PathBuf {
    let local = env::var_os("LOCALAPPDATA").expect("every Windows user has a folder for app data");
    let mut folder = PathBuf::from(local);
    if let Some(family) = package_family() {
        folder.extend(["Packages", &family, "LocalCache", "Local"]);
    }
    folder.join(ID)
}

/// The name of the package if Fettle comes from the Microsoft Store.
#[cfg(windows)]
pub fn package_family() -> Option<String> {
    let mut name = [0; PACKAGE_FAMILY_NAME_MAX_LENGTH as usize + 1];
    let mut length = name.len() as u32;
    // SAFETY: `length` is the size of the buffer.
    let result = unsafe { GetCurrentPackageFamilyName(&mut length, name.as_mut_ptr()) };
    // The length includes the zero at the end.
    (result == ERROR_SUCCESS).then(|| String::from_utf16_lossy(&name[..length as usize - 1]))
}

/// Windows has no separate place for caches.
#[cfg(windows)]
use data_folder as cache_folder;

pub fn database() -> PathBuf {
    data_folder().join("fettle.db")
}

/// Files that can be downloaded again.
pub fn files() -> PathBuf {
    #[cfg(debug_assertions)]
    let demo = crate::demo::is_active();
    #[cfg(not(debug_assertions))]
    let demo = false;
    files_for(demo)
}

fn files_for(demo: bool) -> PathBuf {
    cache_folder().join(if demo { "demo-files" } else { "files" })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_version_in_development_stays_away_from_the_installed_app() {
        assert!(ID.starts_with("dev.sprotte.fettle.dev"));
        let folder = if cfg!(windows) {
            ""
        } else {
            "Library/Application Support/"
        };
        assert!(database().ends_with(format!("{folder}{ID}/fettle.db")));
    }

    #[test]
    fn clearing_the_demo_cache_cannot_reach_normal_files() {
        let normal = files_for(false);
        let demo = files_for(true);
        let folder = if cfg!(windows) { "" } else { "Library/Caches/" };
        assert!(normal.ends_with(format!("{folder}{ID}/files")));
        assert!(!normal.starts_with(&demo) && !demo.starts_with(&normal));
    }
}
