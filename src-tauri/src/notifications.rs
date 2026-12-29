//! Tells the user about what needs them, such as a mention, unless they are looking at Fettle.

use std::{path::Path, sync::Mutex};

use block2::{DynBlock, RcBlock};
use fettle_core::inbox::{Alert, News};
use objc2::{
    DefinedClass, MainThreadOnly, define_class, msg_send,
    rc::Retained,
    runtime::{Bool, NSObject, ProtocolObject},
};
use objc2_foundation::{MainThreadMarker, NSArray, NSBundle, NSError, NSObjectProtocol, NSString};
use objc2_user_notifications::{
    UNAuthorizationOptions, UNMutableNotificationContent, UNNotification,
    UNNotificationPresentationOptions, UNNotificationRequest, UNNotificationResponse,
    UNNotificationSound, UNUserNotificationCenter, UNUserNotificationCenterDelegate,
};
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, Manager, State};

use crate::{LocalStore, window};

/// More at once become a single notification.
const MOST_AT_ONCE: usize = 3;

/// What the user has clicked, until the window has opened it.
#[derive(Default)]
pub struct Clicks(Mutex<Option<Click>>);

#[derive(Debug, Deserialize, PartialEq, Serialize)]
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

pub fn show(account: &str, alerts: &[Alert]) {
    let Some(center) = center().filter(|_| !alerts.is_empty()) else {
        return;
    };
    let account = account.to_owned();
    let notifications = notifications_for(alerts);
    // Asks only the first time, when the user can see what it is about.
    let options = UNAuthorizationOptions::Alert
        | UNAuthorizationOptions::Sound
        | UNAuthorizationOptions::Badge;
    let add = RcBlock::new(move |is_allowed: Bool, _: *mut NSError| {
        if !is_allowed.as_bool() {
            return;
        }
        let center = UNUserNotificationCenter::currentNotificationCenter();
        for notification in &notifications {
            center.addNotificationRequest_withCompletionHandler(
                &request(&account, notification),
                None,
            );
        }
    });
    center.requestAuthorizationWithOptions_completionHandler(options, &add);
}

fn request(account: &str, notification: &Notification) -> Retained<UNNotificationRequest> {
    let content = UNMutableNotificationContent::new();
    content.setTitle(&NSString::from_str(&notification.title));
    content.setSubtitle(&NSString::from_str(&notification.subtitle));
    content.setBody(&NSString::from_str(&notification.text));
    let click = Click {
        account: account.to_owned(),
        issue_id: notification.issue_id.clone(),
        // It would keep macOS from grouping those of the same issue.
        comment_id: None,
    };
    let thread = serde_json::to_string(&click).expect("account and issue IDs are strings");
    content.setThreadIdentifier(&NSString::from_str(&thread));
    let comment_id = notification.comment_id.as_deref().map(NSString::from_str);
    content.setTargetContentIdentifier(comment_id.as_deref());
    content.setSound(Some(&UNNotificationSound::defaultSound()));
    let id = NSString::from_str(&format!("{account}/{}", notification.id));
    UNNotificationRequest::requestWithIdentifier_content_trigger(&id, &content, None)
}

/// The user has read these events in Fettle.
pub fn remove(account: &str, event_ids: &[String]) {
    if let Some(center) = center() {
        let ids: Vec<_> = event_ids
            .iter()
            .map(|id| NSString::from_str(&format!("{account}/{id}")))
            .collect();
        center.removeDeliveredNotificationsWithIdentifiers(&NSArray::from_retained_slice(&ids));
    }
}

/// They belong to an account that the user has left.
pub fn remove_all() {
    if let Some(center) = center() {
        center.removeAllDeliveredNotifications();
    }
}

/// Shows the number of issues with news on the Dock icon.
pub fn update_badge(app: &AppHandle) {
    // Without the database, the window says what is wrong.
    let count = app
        .state::<LocalStore>()
        .with(|store| store.unread_issues());
    if let (Some(window), Ok(count)) = (app.get_webview_window("main"), count) {
        let _ = window.set_badge_count(Some(count).filter(|count| *count > 0));
    }
}

/// `None` for a program that is not an app, such as every version in development. macOS would end it.
fn center() -> Option<Retained<UNUserNotificationCenter>> {
    let path = NSBundle::mainBundle().bundlePath().to_string();
    let is_app = Path::new(&path).extension().is_some_and(|end| end == "app");
    is_app.then(UNUserNotificationCenter::currentNotificationCenter)
}

define_class!(
    // SAFETY: NSObject has no requirements for its subclasses.
    #[unsafe(super(NSObject))]
    #[thread_kind = MainThreadOnly]
    #[ivars = AppHandle]
    struct Delegate;

    // SAFETY: The protocol has no requirements.
    unsafe impl NSObjectProtocol for Delegate {}

    // SAFETY: The methods have the signatures that the protocol asks for.
    unsafe impl UNUserNotificationCenterDelegate for Delegate {
        #[unsafe(method(userNotificationCenter:didReceiveNotificationResponse:withCompletionHandler:))]
        fn clicked(
            &self,
            _center: &UNUserNotificationCenter,
            response: &UNNotificationResponse,
            done: &DynBlock<dyn Fn()>,
        ) {
            let content = response.notification().request().content();
            let thread = content.threadIdentifier().to_string();
            // Older notifications have only an issue ID, which can refer to another site.
            if let Ok(click) = serde_json::from_str::<Click>(&thread) {
                let comment_id = content.targetContentIdentifier().map(|id| id.to_string());
                open(
                    self.ivars(),
                    Click {
                        comment_id,
                        ..click
                    },
                );
            }
            done.call(());
        }

        /// macOS only asks while Fettle is the active app, which it still is after closing its
        /// window.
        #[unsafe(method(userNotificationCenter:willPresentNotification:withCompletionHandler:))]
        fn arrived(
            &self,
            _center: &UNUserNotificationCenter,
            _notification: &UNNotification,
            done: &DynBlock<dyn Fn(UNNotificationPresentationOptions)>,
        ) {
            let window = self.ivars().get_webview_window("main");
            let is_focused = window.is_some_and(|window| window.is_focused().unwrap_or_default());
            done.call((if is_focused {
                UNNotificationPresentationOptions::empty()
            } else {
                UNNotificationPresentationOptions::Banner
                    | UNNotificationPresentationOptions::List
                    | UNNotificationPresentationOptions::Sound
            },));
        }
    }
);

fn open(app: &AppHandle, click: Click) {
    let clicks = app.state::<Clicks>();
    *clicks.0.lock().expect("nothing panics with it") = Some(click);
    // A window that is still loading asks for it later.
    app.emit("notification", ())
        .expect("the event is valid JSON");
    window::show(app);
}

/// Has to run while the app starts, because a click can also be what starts it.
pub fn listen(app: &AppHandle) {
    let Some(center) = center() else { return };
    let main_thread = MainThreadMarker::new().expect("apps start on the main thread");
    let delegate = Delegate::alloc(main_thread).set_ivars(app.clone());
    // SAFETY: `init` of NSObject takes nothing and returns the object.
    let delegate: Retained<Delegate> = unsafe { msg_send![super(delegate), init] };
    center.setDelegate(Some(ProtocolObject::from_ref(&*delegate)));
    // The center does not keep it alive.
    std::mem::forget(delegate);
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
