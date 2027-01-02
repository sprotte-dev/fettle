//! Which Fettle this is. The installed app and versions in development keep separate data.

use std::{env, path::PathBuf};
#[cfg(target_os = "linux")]
use std::{
    fs::{self, DirBuilder, Permissions},
    io,
    os::unix::fs::{DirBuilderExt, PermissionsExt},
    path::Path,
};

#[cfg(windows)]
use windows_sys::Win32::{
    Foundation::ERROR_SUCCESS,
    Storage::Packaging::Appx::{GetCurrentPackageFamilyName, PACKAGE_FAMILY_NAME_MAX_LENGTH},
};

use crate::{accounts::Accounts, credentials::Keychain, logins::Logins};

/// Names the database folder and the saved login. Only `bun run install-app` sets the ID of the
/// installed app. Every other build is a version in development and must not touch its data.
pub const ID: &str = match option_env!("FETTLE_APP_ID") {
    Some(id) => id,
    None => "dev.sprotte.fettle.dev",
};

/// In texts for the user.
pub const COMPUTER: &str = if cfg!(windows) {
    "this PC"
} else if cfg!(target_os = "macos") {
    "this Mac"
} else {
    "this computer"
};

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

/// Where the XDG Base Directory Specification puts something, unless the user has another place for it.
#[cfg(target_os = "linux")]
fn xdg_folder(variable: &str, default: &str) -> PathBuf {
    env::var_os(variable)
        .map(PathBuf::from)
        // The specification says to ignore all others.
        .filter(|folder| folder.is_absolute())
        .unwrap_or_else(|| {
            let home = env::home_dir().expect("every Linux user has a home folder");
            home.join(default)
        })
}

#[cfg(target_os = "linux")]
fn data_folder() -> PathBuf {
    xdg_folder("XDG_DATA_HOME", ".local/share").join(ID)
}

#[cfg(target_os = "linux")]
fn cache_folder() -> PathBuf {
    xdg_folder("XDG_CACHE_HOME", ".cache").join(ID)
}

/// Keeps other users of the computer out of both folders. On a Mac and on Windows, the system already
/// does. Has to run before anything else, such as the web view, creates them.
#[cfg(target_os = "linux")]
pub fn protect_folders() -> io::Result<()> {
    make_private(&data_folder())?;
    make_private(&cache_folder())
}

/// Folders above it that exist already belong to all apps and stay as they are.
#[cfg(target_os = "linux")]
fn make_private(folder: &Path) -> io::Result<()> {
    const ONLY_USER: u32 = 0o700;
    DirBuilder::new()
        .recursive(true)
        .mode(ONLY_USER)
        .create(folder)?;
    fs::set_permissions(folder, Permissions::from_mode(ONLY_USER))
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

/// The databases of all accounts, and the list that says whose they are.
pub fn accounts() -> Accounts {
    Accounts::new(&data_folder(), "fettle", "accounts")
}

/// The saved logins of these accounts.
pub fn logins() -> Logins<Keychain> {
    Logins::new(Keychain, accounts())
}

/// The first database. Only `accounts` knows which one an account has.
pub fn database() -> PathBuf {
    accounts().first_database()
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
        // On Linux, whoever runs the tests can have another folder.
        let folder = if cfg!(target_os = "macos") {
            "Library/Application Support/"
        } else {
            ""
        };
        assert!(database().ends_with(format!("{folder}{ID}/fettle.db")));
    }

    #[test]
    fn clearing_the_demo_cache_cannot_reach_normal_files() {
        let normal = files_for(false);
        let demo = files_for(true);
        let folder = if cfg!(target_os = "macos") {
            "Library/Caches/"
        } else {
            ""
        };
        assert!(normal.ends_with(format!("{folder}{ID}/files")));
        assert!(!normal.starts_with(&demo) && !demo.starts_with(&normal));
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn other_users_cannot_look_into_the_folders() {
        let mode = |folder: &Path| folder.metadata().unwrap().permissions().mode() & 0o777;
        let home = tempfile::tempdir().unwrap();
        let shared = home.path().join("share");
        fs::create_dir(&shared).unwrap();
        fs::set_permissions(&shared, Permissions::from_mode(0o755)).unwrap();

        let new = shared.join("new");
        make_private(&new).unwrap();
        let old = shared.join("old");
        fs::create_dir(&old).unwrap();
        fs::set_permissions(&old, Permissions::from_mode(0o755)).unwrap();
        make_private(&old).unwrap();

        assert_eq!(
            [&new, &old, &shared].map(|folder| mode(folder)),
            [0o700, 0o700, 0o755]
        );
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn only_a_full_path_replaces_the_usual_folder() {
        let home = env::home_dir().unwrap();
        // Cargo sets both. Only the second one is a full path.
        assert_eq!(xdg_folder("CARGO_PKG_NAME", ".cache"), home.join(".cache"));
        let here = PathBuf::from(env!("CARGO_MANIFEST_DIR"));
        assert_eq!(xdg_folder("CARGO_MANIFEST_DIR", ".cache"), here);
        assert_eq!(xdg_folder("FETTLE_NOT_SET", ".cache"), home.join(".cache"));
    }
}
