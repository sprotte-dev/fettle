use std::sync::Mutex;

use fettle_core::{
    issue::{Issue, IssueDetails, search},
    store::{Store, StoreError},
};
use tauri::{Manager, State, Url, WindowEvent, Wry, plugin::TauriPlugin};

#[cfg(feature = "measure")]
mod measure;
mod sync;

/// The database, opened on first use so that the window can show why opening it failed.
#[derive(Default)]
struct LocalStore(Mutex<Option<Store>>);

impl LocalStore {
    fn read<T>(&self, query: impl FnOnce(&Store) -> Result<T, StoreError>) -> Result<T, String> {
        let mut slot = self.0.lock().expect("no earlier query panicked");
        let store = match &mut *slot {
            Some(store) => store,
            empty => empty.insert(open_store().map_err(|error| error.to_string())?),
        };
        query(store).map_err(|error| error.to_string())
    }
}

#[cfg(not(feature = "measure"))]
fn open_store() -> Result<Store, StoreError> {
    Store::open(&Store::default_path())
}

#[cfg(feature = "measure")]
use measure::open_store;

// The commands are async so that a slow disk never blocks the window.

#[tauri::command(async)]
fn list_issues(store: State<LocalStore>) -> Result<Vec<Issue>, String> {
    store.read(Store::issues)
}

#[tauri::command(async)]
fn read_issue(store: State<LocalStore>, id: &str) -> Result<Option<IssueDetails>, String> {
    store.read(|store| store.issue(id))
}

#[tauri::command(async)]
fn search_issues(store: State<LocalStore>, query: &str) -> Result<Vec<Issue>, String> {
    Ok(search(store.read(Store::issues)?, query))
}

/// Keeps websites out of the Fettle window. The context menu of a link in a description could
/// otherwise replace the app with that page.
fn stay_in_app() -> TauriPlugin<Wry> {
    tauri::plugin::Builder::new("stay-in-app")
        .on_navigation(|webview, url| {
            let dev_url = webview
                .config()
                .build
                .dev_url
                .as_ref()
                .filter(|_| cfg!(dev));
            is_app_url(url, dev_url)
        })
        .build()
}

fn is_app_url(url: &Url, dev_url: Option<&Url>) -> bool {
    url.scheme() == "tauri" || dev_url.is_some_and(|dev_url| dev_url.origin() == url.origin())
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .plugin(stay_in_app())
        .manage(LocalStore::default())
        .manage(sync::Background::default())
        .setup(|app| {
            if cfg!(not(feature = "measure")) {
                sync::start(app.handle().clone());
            }
            Ok(())
        })
        .on_window_event(|window, event| {
            if let WindowEvent::Focused(true) = event {
                window.state::<sync::Background>().window_focused();
            }
        })
        .invoke_handler(tauri::generate_handler![
            list_issues,
            read_issue,
            search_issues,
            sync::sync_status,
            #[cfg(feature = "measure")]
            measure::report,
            #[cfg(feature = "measure")]
            measure::change_issues,
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_the_app_itself_may_fill_the_window() {
        let allowed = |url: &str, dev_url: Option<&Url>| is_app_url(&url.parse().unwrap(), dev_url);
        let dev_url = "http://localhost:1420".parse().unwrap();

        assert!(allowed("tauri://localhost", None));
        assert!(!allowed("https://example.com", None));
        assert!(!allowed("file:///etc/passwd", None));
        assert!(!allowed("http://localhost:1420", None));

        assert!(allowed("http://localhost:1420/index.html", Some(&dev_url)));
        assert!(!allowed("http://localhost:3000", Some(&dev_url)));
    }
}
