//! Tells the user about what needs them, such as a mention, unless they are looking at Fettle.

use std::sync::Mutex;

use fettle_core::inbox::{Alert, News};
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, Manager, State};

use crate::{LocalStore, window};

#[cfg_attr(target_os = "macos", path = "notifications/mac.rs")]
#[cfg_attr(windows, path = "notifications/windows.rs")]
#[cfg_attr(target_os = "linux", path = "notifications/linux.rs")]
mod system;

pub use system::{listen, remove, remove_all};

/// More at once become a single notification.
const MOST_AT_ONCE: usize = 3;

/// What the user has clicked, until the window has opened it.
#[derive(Default)]
pub struct Clicks(Mutex<Option<Click>>);

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Click {
    account: String,
    /// `None` when the notification was about several issues.
    issue_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    comment_id: Option<String>,
}

#[tauri::command]
pub fn take_click(clicks: State<Clicks>) -> Option<Click> {
    clicks.0.lock().expect("nothing panics with it").take()
}

#[derive(Debug, PartialEq)]
struct Notification {
    /// The one of the event, so that reading it can remove the notification.
    id: String,
    /// `None` when it is about several issues. macOS groups the others by it.
    issue_id: Option<String>,
    comment_id: Option<String>,
    title: String,
    subtitle: String,
    text: String,
}

impl From<&Alert> for Notification {
    fn from(alert: &Alert) -> Self {
        let author = alert.event.author.as_ref();
        let name = author.map_or("Someone", |person| person.name.as_str());
        let (action, text) = match &alert.event.news {
            News::Comment { text, .. } => ("mentioned you".into(), text.as_str()),
            News::Assigned { .. } => ("assigned an issue to you".into(), ""),
            News::Entered { field } => (format!("added you as {field}"), ""),
            News::Created {
                assigns_user: true, ..
            } => ("created an issue for you".into(), ""),
            News::Created {
                user_as: Some(field),
                mentions_user: false,
                ..
            } => (format!("created an issue with you as {field}"), ""),
            News::Created { .. }
            | News::Mentioned
            | News::Changed { .. }
            | News::FieldChanged { .. } => ("mentioned you in the description".into(), ""),
        };
        Self {
            id: alert.event.id.clone(),
            issue_id: Some(alert.issue_id.clone()),
            comment_id: match &alert.event.news {
                News::Comment { comment_id, .. } => Some(comment_id.clone()),
                _ => None,
            },
            title: format!("{name} {action}"),
            subtitle: format!("{} {}", alert.key, alert.summary),
            text: text.to_owned(),
        }
    }
}

fn notifications_for(alerts: &[Alert]) -> Vec<Notification> {
    if alerts.len() <= MOST_AT_ONCE {
        return alerts.iter().map(Notification::from).collect();
    }
    let mut keys: Vec<&str> = alerts.iter().map(|alert| alert.key.as_str()).collect();
    keys.dedup();
    vec![Notification {
        id: "several".into(),
        issue_id: None,
        comment_id: None,
        title: format!("{} new events for you", alerts.len()),
        subtitle: String::new(),
        text: keys.join(", "),
    }]
}

pub fn show(app: &AppHandle, account: &str, alerts: &[Alert]) {
    if !alerts.is_empty() {
        system::show(app, account, notifications_for(alerts));
    }
}

#[cfg_attr(target_os = "linux", expect(dead_code, reason = "not there yet"))]
fn open(app: &AppHandle, click: Click) {
    let clicks = app.state::<Clicks>();
    *clicks.0.lock().expect("nothing panics with it") = Some(click);
    // A window that is still loading asks for it later.
    app.emit("notification", ())
        .expect("the event is valid JSON");
    window::show(app);
}

/// Opening the database must not hold up the window.
pub fn update_badge_soon(app: &AppHandle) {
    let app = app.clone();
    tauri::async_runtime::spawn_blocking(move || update_badge(&app));
}

/// Shows the number of issues with news on the Dock icon or the taskbar.
pub fn update_badge(app: &AppHandle) {
    // Without the database, the window says what is wrong.
    let store = app.state::<LocalStore>();
    let count = store.state().and_then(|state| {
        let account = state.map(|state| state.account).unwrap_or_default();
        store.read(&account, |store| store.unread_issues())
    });
    if let Ok(count) = count {
        system::set_badge(app, count);
    }
}

#[cfg(test)]
mod tests {
    use fettle_core::{inbox::Event, issue::Person};

    use super::*;

    fn alert(id: &str, news: News) -> Alert {
        Alert {
            issue_id: "1".into(),
            key: format!("TEA-{id}"),
            summary: "Order more tea".into(),
            event: Event {
                id: format!("comment:{id}"),
                created: "2026-12-01T10:00:00Z".parse().unwrap(),
                author: Some(Person {
                    id: "sam".into(),
                    name: "Sam Potter".into(),
                    picture: None,
                }),
                is_for_user: true,
                is_read: false,
                news,
            },
        }
    }

    fn mention(id: &str) -> Alert {
        let news = News::Comment {
            comment_id: id.into(),
            text: "@Me Which one?".into(),
            mentions_user: true,
        };
        alert(id, news)
    }

    #[test]
    fn says_who_wants_what() {
        let [notification] = &notifications_for(&[mention("5")])[..] else {
            panic!("there is one");
        };
        assert_eq!(notification.title, "Sam Potter mentioned you");
        assert_eq!(notification.subtitle, "TEA-5 Order more tea");
        assert_eq!(notification.text, "@Me Which one?");
        assert_eq!(notification.id, "comment:5");
        assert_eq!(notification.comment_id.as_deref(), Some("5"));

        let assigned = News::Assigned {
            to: None,
            to_user: true,
            from_user: false,
        };
        let title = Notification::from(&alert("6", assigned)).title;
        assert_eq!(title, "Sam Potter assigned an issue to you");

        let entered = News::Entered {
            field: "Reviewer".into(),
        };
        let title = Notification::from(&alert("7", entered)).title;
        assert_eq!(title, "Sam Potter added you as Reviewer");
    }

    #[test]
    fn many_at_once_become_one() {
        let alerts = ["1", "2", "3", "4"].map(mention);
        assert_eq!(notifications_for(&alerts[..3]).len(), 3);
        let [notification] = &notifications_for(&alerts)[..] else {
            panic!("there is one");
        };
        assert_eq!(notification.title, "4 new events for you");
        assert_eq!(notification.text, "TEA-1, TEA-2, TEA-3, TEA-4");
        assert_eq!(notification.issue_id, None);
    }
}
