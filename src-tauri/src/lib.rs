use std::sync::Mutex;

#[cfg(debug_assertions)]
use fettle_core::demo;
use fettle_core::store::{Store, StoreError};
use tauri::{Manager, Url, WindowEvent, Wry, plugin::TauriPlugin};

mod commands;
#[cfg(feature = "measure")]
mod measure;
mod sync;

use commands::{board, files, issue, links, lists};

/// The database, opened on first use so that the window can show why opening it failed.
#[derive(Default)]
struct LocalStore(Mutex<Option<Store>>);

impl LocalStore {
    fn with<T>(
        &self,
        query: impl FnOnce(&mut Store) -> Result<T, StoreError>,
    ) -> Result<T, String> {
        let mut slot = self.0.lock().expect("no earlier query panicked");
        let store = match &mut *slot {
            Some(store) => store,
            empty => empty.insert(open_store().map_err(|error| error.to_string())?),
        };
        query(store).map_err(|error| error.to_string())
    }
}

/// Whether the app shows made-up data, without a connection to Jira.
fn is_demo() -> bool {
    #[cfg(debug_assertions)]
    return demo::is_active();
    #[cfg(not(debug_assertions))]
    false
}

#[cfg(not(feature = "measure"))]
fn open_store() -> Result<Store, StoreError> {
    #[cfg(debug_assertions)]
    if demo::is_active() {
        return Store::open(&demo::database());
    }
    Store::open(&fettle_core::app::database())
}

#[cfg(feature = "measure")]
use measure::open_store;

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
        .manage(files::Files::default())
        .register_asynchronous_uri_scheme_protocol(files::SCHEME, |context, request, responder| {
            let app = context.app_handle().clone();
            tauri::async_runtime::spawn(async move {
                responder.respond(files::show_image(&app, &request.uri().to_string()).await);
            });
        })
        .setup(|app| {
            let cache = app.state::<files::Files>().cache();
            cache.remove_unfinished();
            #[cfg(debug_assertions)]
            if demo::is_active() {
                return demo::prepare(&cache);
            }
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
            lists::search_issues,
            lists::read_list,
            lists::list_states,
            lists::show_list,
            lists::list_projects,
            lists::choose_project,
            lists::find_in_jira,
            lists::open_issue,
            board::read_board,
            issue::read_issue,
            issue::load_issue,
            issue::all_comments,
            issue::keep_issue,
            issue::issue_url,
            issue::assignable_people,
            issue::list_priorities,
            issue::list_labels,
            issue::possible_parents,
            issue::list_changes,
            issue::change_issue,
            issue::retry_change,
            issue::discard_change,
            issue::read_draft,
            issue::save_draft,
            files::open_attachment,
            files::save_attachment,
            files::begin_upload,
            files::add_to_upload,
            files::finish_upload,
            links::link_types,
            links::add_link,
            links::remove_link,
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
