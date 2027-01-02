#[cfg(not(feature = "measure"))]
use std::path::PathBuf;
use std::{
    panic::{AssertUnwindSafe, catch_unwind},
    sync::Mutex,
};

#[cfg(debug_assertions)]
use fettle_core::demo;
use fettle_core::{
    log,
    store::{Store, StoreError},
};
use tauri::{Manager, Url, WindowEvent, Wry, plugin::TauriPlugin};

mod autostart;
mod commands;
#[cfg(target_os = "macos")]
mod mac_menu;
#[cfg(feature = "measure")]
mod measure;
mod notifications;
mod sync;
mod window;

use commands::{
    board, create, files, filters, inbox, issue, links, lists, releases, report, setup, updates,
};

/// What the user sees when Fettle itself is wrong.
const UNEXPECTED: &str = "Something in Fettle went wrong. Try again.";

/// The database, opened on first use so that the window can show why opening it failed.
#[derive(Default)]
struct LocalStore(Mutex<Option<Store>>);

impl LocalStore {
    fn with<T>(
        &self,
        query: impl FnOnce(&mut Store) -> Result<T, StoreError>,
    ) -> Result<T, String> {
        let mut slot = self.0.lock().expect("a query cannot panic with it");
        let work = || {
            let store = match &mut *slot {
                Some(store) => store,
                empty => empty.insert(open_store()?),
            };
            query(store)
        };
        // Otherwise, the lock would refuse every later query. An open transaction is rolled back.
        match catch_unwind(AssertUnwindSafe(work)) {
            Ok(result) => result
                .inspect_err(|error| log::failed("A query", error))
                .map_err(|error| error.to_string()),
            Err(_) => Err(UNEXPECTED.to_owned()),
        }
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
fn database() -> PathBuf {
    #[cfg(debug_assertions)]
    if demo::is_active() {
        return demo::database();
    }
    fettle_core::app::database()
}

#[cfg(not(feature = "measure"))]
fn open_store() -> Result<Store, StoreError> {
    // Another user could read everything in a folder that is theirs.
    #[cfg(target_os = "linux")]
    fettle_core::app::protect_folders()?;
    Store::open(&database())
}

#[cfg(feature = "measure")]
use measure::{database, open_store};

/// Keeps websites out of the Fettle window. The context menu of a link in a description could
/// otherwise replace the app with that page. macOS also asks for the frame that shows a PDF file.
fn stay_in_app() -> TauriPlugin<Wry> {
    tauri::plugin::Builder::new("stay-in-app")
        .on_navigation(|webview, url| {
            let dev_url = webview
                .config()
                .build
                .dev_url
                .as_ref()
                .filter(|_| cfg!(dev));
            is_app_url(url, dev_url) || url.scheme() == files::SCHEME
        })
        .build()
}

fn is_app_url(url: &Url, dev_url: Option<&Url>) -> bool {
    let is_app = if cfg!(windows) {
        // Apps cannot have a scheme of their own there.
        url.as_str().starts_with("http://tauri.localhost/")
    } else {
        url.scheme() == "tauri"
    };
    is_app || dev_url.is_some_and(|dev_url| dev_url.origin() == url.origin())
}

/// The ID of the app as a name on D-Bus, where Linux finds out whether Fettle is already running. No
/// part of it may start with a digit there, unlike the ID of a worktree, and Fettle would not start.
#[cfg(any(test, all(not(target_os = "macos"), not(feature = "measure"))))]
fn bus_name(id: &str) -> String {
    let parts = id.split('.').map(|part| {
        let mark = if part.starts_with(|letter: char| letter.is_ascii_digit()) {
            "_"
        } else {
            ""
        };
        format!("{mark}{part}")
    });
    parts.collect::<Vec<_>>().join(".")
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    #[cfg(all(target_os = "linux", not(feature = "measure")))]
    if window::hand_over(&bus_name(fettle_core::app::ID)) {
        return;
    }
    if cfg!(not(feature = "measure")) {
        // Before the web view creates them. If it fails, `open_store` says why, and another user
        // could read the log.
        #[cfg(target_os = "linux")]
        let is_private = fettle_core::app::protect_folders().is_ok();
        #[cfg(not(target_os = "linux"))]
        let is_private = true;
        if is_private {
            report::start_log();
        }
    }
    let builder = tauri::Builder::default();
    #[cfg(target_os = "macos")]
    let builder = mac_menu::add(builder);
    // macOS does this itself. It has to be the first plugin.
    #[cfg(all(not(target_os = "macos"), not(feature = "measure")))]
    let builder = builder.plugin(
        tauri_plugin_single_instance::Builder::new()
            .callback(|app, arguments, _| window::show_again(app, &arguments))
            .dbus_id(bus_name(fettle_core::app::ID))
            .build(),
    );
    let mut context = tauri::generate_context!();
    // Two versions with the same data are the same app, however they were built.
    context.config_mut().identifier = fettle_core::app::ID.into();
    let app = builder
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(stay_in_app())
        .manage(LocalStore::default())
        .manage(setup::LoginCheck::default())
        .manage(updates::Updates::default())
        .manage(sync::Background::default())
        .manage(notifications::Clicks::default())
        .manage(files::Files::default())
        .register_asynchronous_uri_scheme_protocol(files::SCHEME, |context, request, responder| {
            let app = context.app_handle().clone();
            tauri::async_runtime::spawn(async move {
                responder.respond(files::show_file(&app, &request.uri().to_string()).await);
            });
        })
        .setup(|app| {
            log::started(&report::system());
            let cache = app.state::<files::Files>().cache();
            cache.remove_unfinished();
            files::finish_deletions(app.handle());
            notifications::listen(app.handle());
            window::listen(app.handle())?;
            // `tauri.conf.json` hides it, because only now it is known who has opened Fettle.
            if !autostart::was_used() {
                window::show(app.handle());
            }
            #[cfg(debug_assertions)]
            if demo::is_active() {
                app.state::<sync::Background>().show_demo();
                demo::prepare(&cache)?;
                notifications::update_badge(app.handle());
                return Ok(());
            }
            if cfg!(not(feature = "measure")) {
                notifications::update_badge_soon(app.handle());
                sync::start(app.handle().clone());
            }
            Ok(())
        })
        .on_window_event(|window, event| match event {
            WindowEvent::Focused(true) => window.state::<sync::Background>().window_focused(),
            // A measurement cannot go on without its window.
            WindowEvent::CloseRequested { api, .. } if cfg!(not(feature = "measure")) => {
                api.prevent_close();
                window::close(window);
            }
            _ => {}
        })
        .invoke_handler(tauri::generate_handler![
            lists::search_issues,
            lists::read_list,
            lists::list_states,
            lists::list_statuses,
            lists::read_status_order,
            lists::save_status_order,
            lists::show_lists,
            lists::list_projects,
            lists::choose_project,
            lists::list_fields,
            lists::choose_field,
            lists::has_watching,
            lists::find_in_jira,
            lists::open_issue,
            inbox::read_inbox,
            inbox::mark_events,
            notifications::take_click,
            board::read_board,
            create::unfinished_issue,
            create::save_new_issue,
            create::create_types,
            create::load_create_types,
            create::create_form,
            create::load_create_form,
            create::people_in_project,
            create::find_people_in_project,
            create::options_for_new,
            create::find_options_for_new,
            create::parents_in_project,
            create::create_issue,
            create::find_created_issue,
            create::forget_attempt,
            create::project_url,
            issue::read_issue,
            issue::read_issue_row,
            issue::read_issue_rows,
            issue::find_issue_rows,
            issue::forms_of,
            issue::transitions_of,
            issue::load_transitions,
            issue::load_issue,
            issue::load_tabs,
            issue::all_comments,
            issue::issue_history,
            issue::keep_issue,
            issue::save_issues_in_tabs,
            issue::issue_url,
            issue::assignable_people,
            issue::find_people,
            issue::field_options,
            issue::find_field_options,
            issue::list_priorities,
            issue::list_labels,
            issue::possible_parents,
            issue::list_changes,
            issue::change_issue,
            issue::change_several_issues,
            issue::save_selected_issues,
            issue::flag_edit,
            issue::retry_change,
            issue::retry_changes,
            issue::expect_editable,
            issue::discard_change,
            issue::unfinished_fields,
            issue::read_draft,
            issue::save_draft,
            files::preview_attachment,
            files::open_attachment,
            files::save_attachment,
            files::delete_attachment,
            files::begin_upload,
            files::add_to_upload,
            files::cancel_upload,
            files::finish_upload,
            files::find_attached_picture,
            links::load_web_links,
            links::add_web_link,
            links::remove_web_link,
            links::link_types,
            links::add_link,
            links::remove_link,
            releases::create_release,
            releases::change_release,
            releases::delete_release,
            releases::count_unresolved,
            filters::list_filters,
            filters::find_filters,
            filters::choose_filter,
            filters::check_query,
            filters::list_views,
            filters::save_view,
            filters::delete_view,
            filters::read_dashboards,
            filters::save_dashboards,
            setup::read_session,
            setup::check_site,
            setup::uses_token,
            setup::check_login,
            setup::forget_login,
            setup::log_in,
            setup::log_out,
            setup::about,
            report::read_diagnostics,
            report::log_window_error,
            autostart::read_autostart,
            autostart::set_autostart,
            updates::find_update,
            updates::download_update,
            updates::install_update,
            sync::sync_status,
            #[cfg(feature = "measure")]
            measure::measure_mode,
            #[cfg(feature = "measure")]
            measure::report,
            #[cfg(feature = "measure")]
            measure::change_issues,
        ])
        .build(context)
        .expect("error while building tauri application");
    #[cfg(feature = "measure")]
    measure::run(app);
    #[cfg(all(not(feature = "measure"), not(target_os = "macos")))]
    app.run(|_, event| {
        // A click on one that is left could not open anything.
        if let tauri::RunEvent::Exit = event {
            notifications::remove_all();
        }
    });
    #[cfg(all(not(feature = "measure"), target_os = "macos"))]
    app.run(|app, event| {
        // A click on the Dock icon, or opening Fettle again.
        if let tauri::RunEvent::Reopen { .. } = event {
            window::show(app);
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_query_that_panics_does_not_stop_the_next_ones() {
        let folder = tempfile::tempdir().unwrap();
        let store = Store::open(&folder.path().join("test.db")).unwrap();
        let store = LocalStore(Mutex::new(Some(store)));

        let result = store.with(|_| -> Result<(), _> { panic!("a query fails") });
        assert_eq!(result, Err(UNEXPECTED.to_owned()));
        assert_eq!(store.with(|store| store.last_sync()), Ok(None));
    }

    #[test]
    fn a_worktree_has_a_valid_name_on_the_bus() {
        let id = "dev.sprotte.fettle.dev";
        assert_eq!(bus_name(id), id);
        assert_eq!(bus_name(&format!("{id}.a1")), format!("{id}.a1"));
        assert_eq!(bus_name(&format!("{id}.1a")), format!("{id}._1a"));
    }

    #[test]
    fn only_the_app_itself_may_fill_the_window() {
        let allowed = |url: &str, dev_url: Option<&Url>| is_app_url(&url.parse().unwrap(), dev_url);
        let dev_url = "http://localhost:1420".parse().unwrap();

        let (app, elsewhere) = if cfg!(windows) {
            (
                "http://tauri.localhost",
                "http://tauri.localhost.example.com",
            )
        } else {
            ("tauri://localhost", "http://tauri.localhost")
        };
        assert!(allowed(app, None));
        assert!(!allowed(elsewhere, None));
        assert!(!allowed("https://example.com", None));
        assert!(!allowed("file:///etc/passwd", None));
        assert!(!allowed("http://localhost:1420", None));

        assert!(allowed("http://localhost:1420/index.html", Some(&dev_url)));
        assert!(!allowed("http://localhost:3000", Some(&dev_url)));
    }
}
