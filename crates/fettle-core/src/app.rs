//! Which Fettle this is. The installed app and versions in development keep separate data.

use std::{env, path::PathBuf};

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
#[cfg(windows)]
fn data_folder() -> PathBuf {
    let local = env::var_os("LOCALAPPDATA").expect("every Windows user has a folder for app data");
    PathBuf::from(local).join(ID)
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
