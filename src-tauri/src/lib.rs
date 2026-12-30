#[cfg(not(feature = "measure"))]
use std::path::PathBuf;
use std::sync::Mutex;

#[cfg(debug_assertions)]
use fettle_core::demo;
use fettle_core::store::{Store, StoreError};
use tauri::{
    AppHandle, Emitter, Manager, Url, WindowEvent, Wry,
    menu::{Menu, MenuItem, PredefinedMenuItem},
    plugin::TauriPlugin,
};

mod commands;
#[cfg(feature = "measure")]
mod measure;
mod notifications;
mod sync;
mod window;

use commands::{board, create, files, filters, inbox, issue, links, lists, setup, updates};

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
fn database() -> PathBuf {
    #[cfg(debug_assertions)]
    if demo::is_active() {
        return demo::database();
    }
    fettle_core::app::database()
}

#[cfg(not(feature = "measure"))]
fn open_store() -> Result<Store, StoreError> {
    Store::open(&database())
}

#[cfg(feature = "measure")]
use measure::{database, open_store};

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

const SETTINGS: &str = "settings";

/// The usual menu of a Mac app, with the settings where every app has them.
fn menu(app: &AppHandle) -> tauri::Result<Menu<Wry>> {
    let menu = Menu::default(app)?;
    if let Some(app_menu) = menu.items()?.first().and_then(|item| item.as_submenu()) {
        let settings = MenuItem::with_id(app, SETTINGS, "Settings…", true, Some("CmdOrCtrl+,"))?;
        app_menu.insert_items(&[&settings, &PredefinedMenuItem::separator(app)?], 2)?;
    }
    Ok(menu)
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let app = tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(stay_in_app())
        .menu(menu)
        .on_menu_event(|app, event| {
            if event.id() == SETTINGS {
                window::show(app);
                app.emit(SETTINGS, ()).expect("the event is valid JSON");
            }
        })
        .manage(LocalStore::default())
        .manage(setup::LoginCheck::default())
        .manage(updates::Updates::default())
        .manage(sync::Background::default())
        .manage(notifications::Clicks::default())
        .manage(window::Closing::default())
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
            notifications::listen(app.handle());
            window::listen(app.handle());
            #[cfg(debug_assertions)]
            if demo::is_active() {
                app.state::<sync::Background>().show_demo();
                demo::prepare(&cache)?;
                notifications::update_badge(app.handle());
                return Ok(());
            }
            if cfg!(not(feature = "measure")) {
                let handle = app.handle().clone();
                // Opening the database must not hold up the window.
                tauri::async_runtime::spawn_blocking(move || notifications::update_badge(&handle));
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
            issue::load_issue,
            issue::all_comments,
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
            issue::retry_change,
            issue::discard_change,
            issue::unfinished_fields,
            issue::read_draft,
            issue::save_draft,
            files::open_attachment,
            files::save_attachment,
            files::begin_upload,
            files::add_to_upload,
            files::cancel_upload,
            files::finish_upload,
            links::link_types,
            links::add_link,
            links::remove_link,
            filters::list_filters,
            filters::find_filters,
            filters::choose_filter,
            filters::list_views,
            filters::save_view,
            filters::delete_view,
            filters::read_dashboards,
            filters::save_dashboards,
            setup::read_session,
            setup::check_login,
            setup::forget_login,
            setup::log_in,
            setup::log_out,
            setup::about,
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
        .build(tauri::generate_context!())
        .expect("error while building tauri application");
    #[cfg(feature = "measure")]
    measure::run(app);
    #[cfg(not(feature = "measure"))]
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
