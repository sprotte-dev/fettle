//! Which Fettle this is. The installed app and versions in development keep separate data.

use std::{env, path::PathBuf};

/// Names the database folder and the Keychain item. Only `bun run install-app` sets the ID of the
/// installed app. Every other build is a version in development and must not touch its data.
pub const ID: &str = match option_env!("FETTLE_APP_ID") {
    Some(id) => id,
    None => "dev.sprotte.fettle.dev",
};

/// The database in `~/Library/Application Support`.
pub fn database() -> PathBuf {
    env::home_dir()
        .expect("every macOS user has a home folder")
        .join("Library/Application Support")
        .join(ID)
        .join("fettle.db")
}

/// Files that can be downloaded again. macOS may delete this folder when it needs space.
pub fn files() -> PathBuf {
    env::home_dir()
        .expect("every macOS user has a home folder")
        .join("Library/Caches")
        .join(ID)
        .join("files")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_version_in_development_stays_away_from_the_installed_app() {
        assert!(ID.starts_with("dev.sprotte.fettle.dev"));
        assert!(database().ends_with(format!("Library/Application Support/{ID}/fettle.db")));
    }
}
